#!/usr/bin/env ruby
# frozen_string_literal: true

require "json"
require "optparse"
require "fileutils"
require "yaml"

ROOT = File.expand_path("..", __dir__)
SOURCE = File.join(ROOT, "openapi/plaky115-dx.openapi.yaml")
OUT = File.join(ROOT, "openapi/plaky115-operation-metadata.json")

HTTP_METHODS = %w[get post put patch delete head options trace].freeze
COMPACT_KINDS = %w[raw space board item comment itemGroup itemFile downloadLink].freeze
CONFIRMATIONS = %w[none destructive].freeze
MCP_SCOPES = %w[read write destructive].freeze

# Every x-plaky115-* key this toolkit reads. An operation extension maps to the keys its object may
# carry, or to nil when its value is not an object or is free-form.
EXTENSION_PREFIX = "x-plaky115-"
OPERATION_EXTENSIONS = {
  "x-plaky115-compact-kind" => nil,
  "x-plaky115-confirmation" => nil,
  "x-plaky115-file-name-properties" => nil,
  "x-plaky115-filename-policy" => %w[maxUtf8Bytes evidence],
  "x-plaky115-mcp" => %w[name title scopes readOnlyHint destructiveHint idempotentHint openWorldHint],
  "x-plaky115-pagination" => %w[kind pageParameter sizeParameter resultsPointer hasMorePointer],
  "x-plaky115-request-media-type" => nil,
  "x-plaky115-sensitive-output" => nil,
  "x-plaky115-success-status" => nil,
  "x-plaky115-usage-example" => %w[title description position request response],
}.freeze
# Read from schemas by the type generator and the overlay tests, never from an operation.
SCHEMA_EXTENSIONS = %w[x-plaky115-evidence x-plaky115-unknown-attribute-type].freeze

PARAMETER_SCHEMA_KEYS = %w[
  type format enum default minimum maximum exclusiveMinimum exclusiveMaximum
  minLength maxLength pattern minItems maxItems uniqueItems multipleOf
].freeze

# Words that only describe. Every other keyword would change what is accepted or sent, so one that the metadata does
# not carry stops generation instead of being dropped.
DESCRIPTIVE_SCHEMA_KEYS = %w[title description example examples].freeze
PARAMETER_KEYS = %w[name in required style explode schema description example examples].freeze

# OpenAPI int32 is a range, not only a label. Stating it as explicit bounds lets
# the CLI and MCP generators enforce it without interpreting formats themselves.
INT32_BOUNDS = { "minimum" => -2_147_483_648, "maximum" => 2_147_483_647 }.freeze

def load_yaml(path)
  YAML.safe_load(File.read(path), aliases: true)
end

def fetch_ref(schema, spec, seen = [])
  return schema unless schema.is_a?(Hash) && schema["$ref"]

  reference = schema.fetch("$ref")
  raise ArgumentError, "only local $ref values are supported: #{reference}" unless reference.start_with?("#/")
  raise ArgumentError, "cyclic local $ref: #{reference}" if seen.include?(reference)
  # The target alone is read, so a constraint beside the reference would be dropped.
  siblings = schema.keys - ["$ref"] - DESCRIPTIVE_SCHEMA_KEYS
  raise ArgumentError, "keyword #{siblings.first} beside $ref #{reference} is not supported" unless siblings.empty?

  pointer = reference.delete_prefix("#/").split("/").map do |part|
    part.gsub("~1", "/").gsub("~0", "~")
  end
  resolved = pointer.reduce(spec) { |node, part| node.fetch(part) }
  fetch_ref(resolved, spec, seen + [reference])
end

def success_responses(operation, spec)
  operation.fetch("responses", {}).each_with_object([]) do |(status, raw_response), responses|
    next unless status.to_s.match?(/\A2\d\d\z/)

    responses << [status.to_i, fetch_ref(raw_response, spec)]
  end.sort_by(&:first)
end

def required_properties(schema, label)
  required = schema["required"]
  return [] if required.nil?
  unless required.is_a?(Array) && required.all? { |property| property.is_a?(String) } && required.uniq == required
    raise ArgumentError, "#{label} required must be a unique string array"
  end

  required
end

def success_shape(status, response, spec, operation)
  return { "status" => status, "kind" => "void" } if [204, 205].include?(status)

  content = response.is_a?(Hash) ? response["content"] : nil
  return { "status" => status, "kind" => "void" } unless content.is_a?(Hash) && !content.empty?

  media_type = content.key?("application/json") ? "application/json" : content.keys.sort.first
  raw_schema = content.dig(media_type, "schema")
  raise ArgumentError, "successful response #{status} schema is required" unless raw_schema.is_a?(Hash)

  schema = fetch_ref(raw_schema, spec)
  root_kind = schema.is_a?(Hash) ? schema["type"] : nil
  raise ArgumentError, "successful response #{status} schema type is required" unless root_kind
  unless %w[object array].include?(root_kind)
    raise ArgumentError, "successful response #{status} has unsupported root type #{root_kind.inspect}"
  end
  kind = root_kind == "array" ? "json-array" : "json-object"
  kind = "paged-object" if operation.key?("x-plaky115-pagination") && kind == "json-object"
  output = {
    "status" => status,
    "kind" => kind,
    "mediaType" => media_type,
    "schemaRef" => raw_schema["$ref"],
    "rootKind" => root_kind,
  }.compact
  if root_kind == "object"
    output["requiredProperties"] = required_properties(schema, "successful response #{status}")
    # A property the contract types as ["array", "null"] is not checked: a response that breaks a checked one makes a
    # write ambiguous, and that rule covers only what the surfaces read.
    optional_arrays = schema.fetch("properties", {}).select do |key, property|
      fetch_ref(property, spec)["type"] == "array" && !output["requiredProperties"].include?(key)
    end.keys
    output["optionalArrayProperties"] = optional_arrays unless optional_arrays.empty?
  end
  if operation["method"].to_s.casecmp("post").zero? && root_kind == "object" && schema.dig("properties", "id")
    output["createdIdPointer"] = "$.id"
  end
  output["sensitiveLink"] = true if operation["x-plaky115-sensitive-output"] == true
  output
end

def success_metadata(operation, spec)
  responses = success_responses(operation, spec)
  raise ArgumentError, "operation has no numeric 2xx response" if responses.empty?

  selected_status = operation["x-plaky115-success-status"]&.to_i
  selected_status ||= responses.first.first
  selected = responses.find { |status, _response| status == selected_status }
  raise ArgumentError, "selected success status is unavailable: #{selected_status}" unless selected

  shapes = responses.map { |status, response| success_shape(status, response, spec, operation) }
  if !operation.key?("x-plaky115-success-status") && shapes.map { |shape| shape["kind"] }.uniq.length > 1
    kinds = shapes.map { |shape| "#{shape['status']}=#{shape['kind']}" }.join(", ")
    raise ArgumentError, "incompatible successful response kinds: #{kinds}"
  end
  shape = shapes.find { |candidate| candidate["status"] == selected_status }
  signature = ->(candidate) { candidate.reject { |key| key == "status" } }
  compatible = shapes.select { |candidate| signature.call(candidate) == signature.call(shape) }
  statuses = compatible.map { |candidate| candidate.fetch("status") }
  shape["statuses"] = statuses if statuses.length > 1
  shape
end

def response_schema(operation, success, spec)
  response = success_responses(operation, spec).find { |status, _value| status == success.fetch("status") }&.last
  raw_schema = response&.dig("content", success["mediaType"], "schema")
  raw_schema ? fetch_ref(raw_schema, spec) : {}
end

def list_operation?(operation, success, spec)
  return true if operation.key?("x-plaky115-pagination")
  return true if success["kind"] == "json-array"

  schema = response_schema(operation, success, spec)
  !!(schema.is_a?(Hash) && schema.dig("properties", "hasMore"))
end

# Scope and read-only annotations select the MCP mount scope and the receipt
# path, so they must agree with the HTTP method instead of being trusted alone.
#
# destructiveHint is the MCP annotation, where false promises only additive
# updates. The destructive scope is the narrower class that also requires
# confirmation, so the scope implies the hint and never the reverse.
def validate_method_semantics!(method, read_only, destructive_hint, scopes)
  unknown = scopes - MCP_SCOPES
  raise ArgumentError, "unknown MCP scope #{unknown.first}" unless unknown.empty?
  raise ArgumentError, "MCP readOnlyHint must be true exactly for GET operations" if read_only != (method == "get")
  if read_only && scopes != ["read"]
    raise ArgumentError, "read-only operation requires exactly the read scope"
  end
  if !read_only && (!scopes.include?("write") || scopes.include?("read"))
    raise ArgumentError, "mutation requires the write scope without the read scope"
  end
  raise ArgumentError, "destructiveHint must be false for a read-only operation" if read_only && destructive_hint
  guarded = scopes.include?("destructive")
  raise ArgumentError, "destructive scope requires destructiveHint" if guarded && !destructive_hint
  raise ArgumentError, "DELETE operation must be destructive" if method == "delete" && !(destructive_hint && guarded)
end

# One description per operation reaches every surface: the MCP tool description,
# the docs index and raw CLI help. A second copy under x-plaky115-mcp could drift.
def operation_description(operation)
  mcp = operation["x-plaky115-mcp"]
  return collapse_whitespace(operation["description"]) unless mcp.is_a?(Hash)

  if mcp.key?("description")
    raise ArgumentError, "x-plaky115-mcp.description is not supported; the operation description is the single source"
  end
  description = operation["description"]
  raise ArgumentError, "operation description is required" unless description.is_a?(String) && !description.strip.empty?

  collapse_whitespace(description)
end

def operation_semantics(operation, method)
  mcp = operation["x-plaky115-mcp"]
  return {
    "mcpName" => nil,
    "mcpTitle" => nil,
    "scopes" => [],
    "readOnly" => false,
    "destructive" => false,
    "destructiveHint" => false,
    "idempotent" => false,
    "openWorld" => true,
    "confirmation" => nil,
    "compactKind" => nil,
    "sensitiveOutput" => nil,
  } unless mcp

  raise ArgumentError, "x-plaky115-mcp must be an object" unless mcp.is_a?(Hash)
  name = mcp["name"]
  title = mcp["title"]
  scopes = mcp["scopes"]
  raise ArgumentError, "MCP name is invalid" unless name.is_a?(String) && name.match?(/\Aplaky_[a-z0-9_]+\z/)
  raise ArgumentError, "MCP title is required" unless title.is_a?(String) && !title.strip.empty?
  unless scopes.is_a?(Array) && !scopes.empty? && scopes.all? { |scope| scope.is_a?(String) } && scopes.uniq == scopes
    raise ArgumentError, "MCP scopes must be a non-empty unique string array"
  end

  hints = %w[readOnlyHint destructiveHint idempotentHint openWorldHint]
  hints.each do |hint|
    raise ArgumentError, "MCP #{hint} must be boolean" unless [true, false].include?(mcp[hint])
  end
  confirmation = operation["x-plaky115-confirmation"]
  compact_kind = operation["x-plaky115-compact-kind"]
  sensitive_output = operation["x-plaky115-sensitive-output"]
  raise ArgumentError, "invalid confirmation: #{confirmation.inspect}" unless CONFIRMATIONS.include?(confirmation)
  raise ArgumentError, "invalid compact kind: #{compact_kind.inspect}" unless COMPACT_KINDS.include?(compact_kind)
  unless [true, false].include?(sensitive_output)
    raise ArgumentError, "sensitive output must be boolean"
  end

  destructive_hint = mcp.fetch("destructiveHint")
  validate_method_semantics!(method, mcp.fetch("readOnlyHint"), destructive_hint, scopes)
  # "destructive" is the scope and confirmation class, one fact declared twice.
  destructive = scopes.include?("destructive")
  if destructive != (confirmation == "destructive")
    raise ArgumentError, "destructive scope and destructive confirmation must be declared together"
  end

  {
    "mcpName" => name,
    "mcpTitle" => title,
    "scopes" => scopes,
    "readOnly" => mcp.fetch("readOnlyHint"),
    "destructive" => destructive,
    "destructiveHint" => destructive_hint,
    "idempotent" => mcp.fetch("idempotentHint"),
    "openWorld" => mcp.fetch("openWorldHint"),
    "confirmation" => confirmation,
    "compactKind" => compact_kind,
    "sensitiveOutput" => sensitive_output,
  }
end

def request_metadata(operation, spec)
  raw_request = operation["requestBody"]
  return { "kind" => "none", "required" => false } unless raw_request

  request = fetch_ref(raw_request, spec)
  raise ArgumentError, "requestBody must resolve to an object" unless request.is_a?(Hash)

  content = request["content"]
  raise ArgumentError, "requestBody content must be an object" unless content.is_a?(Hash)

  supported = content.keys & ["application/json", "multipart/form-data"]
  selected = operation["x-plaky115-request-media-type"]
  if selected
    raise ArgumentError, "selected request media type is unavailable: #{selected}" unless supported.include?(selected)
  elsif supported.length > 1
    raise ArgumentError, "multiple supported request media types require x-plaky115-request-media-type"
  else
    selected = supported.first
  end
  raise ArgumentError, "unsupported request media types: #{content.keys.join(', ')}" unless selected
  unsupported = content.keys - supported
  if operation["x-plaky115-request-media-type"].nil? && !unsupported.empty?
    raise ArgumentError, "unsupported request media type #{unsupported.first} requires x-plaky115-request-media-type"
  end

  raw_schema = content.dig(selected, "schema")
  raise ArgumentError, "request schema is required for #{selected}" unless raw_schema.is_a?(Hash)

  schema_ref = raw_schema["$ref"]
  schema = fetch_ref(raw_schema, spec)
  check_body_schema(schema, spec, "#{selected} request")
  output = {
    "kind" => selected == "application/json" ? "json" : "multipart",
    "required" => request["required"] == true,
    "mediaType" => selected,
    "schemaRef" => schema_ref,
    "rootKind" => schema["type"],
  }.compact
  if schema["type"] == "object"
    required = required_properties(schema, "#{selected} request")
    min_properties = schema.fetch("minProperties", 0)
    unless min_properties.is_a?(Integer) && min_properties >= 0
      raise ArgumentError, "#{selected} request minProperties must be a non-negative integer"
    end
    output["requiredProperties"] = required
    if selected == "application/json"
      scalar_schemas = required.each_with_object({}) do |name, schemas|
        property = fetch_ref(schema.fetch("properties", {})[name], spec)
        if property && %w[string integer number boolean].include?(property["type"])
          schemas[name] = parameter_schema(property, spec, name)
        end
      end
      output["requiredScalarSchemas"] = scalar_schemas unless scalar_schemas.empty?
    end
    target_ids = schema.fetch("properties", {}).select do |name, raw_property|
      property = fetch_ref(raw_property, spec)
      name.end_with?("Id") && property["type"] == "integer" && property["format"] == "int64"
    end.keys
    output["targetIdProperties"] = target_ids unless target_ids.empty?
    if selected == "application/json"
      id_arrays = schema.fetch("properties", {}).select do |name, raw_property|
        property = fetch_ref(raw_property, spec)
        items = property["type"] == "array" && property["items"] ? fetch_ref(property["items"], spec) : nil
        items && items["type"] == "integer" && items["format"] == "int64"
      end.keys
      output["idArrayProperties"] = id_arrays unless id_arrays.empty?
    end
    output["allowEmptyObject"] = required.empty? && min_properties.zero?
  end
  if operation.key?("x-plaky115-file-name-properties")
    names = operation["x-plaky115-file-name-properties"]
    properties = selected == "application/json" && schema["type"] == "object" ? schema.fetch("properties", {}) : {}
    unless names.is_a?(Array) && !names.empty? && names.uniq.length == names.length &&
           names.all? { |name| properties[name] && fetch_ref(properties[name], spec)["type"] == "string" }
      raise ArgumentError, "x-plaky115-file-name-properties must name distinct string properties of the JSON request body"
    end
    output["fileNameProperties"] = names
  end
  output["parts"] = multipart_parts(schema, spec) if selected == "multipart/form-data"
  if operation["x-plaky115-filename-policy"]
    policy = operation.fetch("x-plaky115-filename-policy")
    unless policy.is_a?(Hash) && policy["maxUtf8Bytes"].is_a?(Integer) && policy["maxUtf8Bytes"] > 0 && policy["evidence"].is_a?(String)
      raise ArgumentError, "x-plaky115-filename-policy must include a positive maxUtf8Bytes and evidence"
    end
    output["filenamePolicy"] = {
      "maxUtf8Bytes" => policy.fetch("maxUtf8Bytes"),
      "evidence" => policy.fetch("evidence"),
    }
  end
  output
end

# The keywords a request body may use. The surfaces check a required string, IDs,
# arrays of IDs and file names, and leave the rest of a body to the API, so a
# keyword here is either carried or harmless to leave out. Any other one could
# hide an ID, a required property or a value the contract excludes.
BODY_KEYS = {
  "object" => %w[type properties required minProperties additionalProperties],
  "array" => %w[type items uniqueItems],
  "string" => PARAMETER_SCHEMA_KEYS,
  "integer" => PARAMETER_SCHEMA_KEYS,
  "number" => PARAMETER_SCHEMA_KEYS,
  "boolean" => PARAMETER_SCHEMA_KEYS,
  nil => [],
}.freeze
ID_KEYS = %w[type format].freeze

# An ID is checked as a property of the body whose name ends in Id, and as an element of an array property of the body.
def check_body_schema(raw_schema, spec, label, place = :body, seen = [])
  schema = fetch_ref(raw_schema, spec)
  raise ArgumentError, "#{label} must be a schema object" unless schema.is_a?(Hash)
  return if seen.any? { |visited_place, visited| visited_place == place && visited.equal?(schema) }

  seen += [[place, schema]]
  type = schema["type"]
  raise ArgumentError, "#{label} has a list of types, which is not supported" if type.is_a?(Array)
  raise ArgumentError, "#{label} has unsupported type #{type.inspect}" unless BODY_KEYS.key?(type)

  id = type == "integer" && schema["format"] == "int64"
  raise ArgumentError, "#{label} is an ID in a place no surface checks" if id && !%i[id element].include?(place)

  allowed = id ? ID_KEYS : BODY_KEYS.fetch(type)
  items = type == "array" ? fetch_ref(schema["items"], spec) : nil
  allowed -= %w[uniqueItems] if items.is_a?(Hash) && items["format"] == "int64"
  unknown = schema.keys - allowed - DESCRIPTIVE_SCHEMA_KEYS - SCHEMA_EXTENSIONS
  raise ArgumentError, "#{label} has unsupported keyword #{unknown.first}" unless unknown.empty?
  if schema["additionalProperties"] == false
    raise ArgumentError, "#{label} has unsupported additionalProperties: false"
  end

  inner = ->(of_body) { place == :body ? of_body : :nested }
  check_body_schema(schema["items"], spec, "#{label} items", %i[id property].include?(place) ? :element : :nested, seen) if type == "array"
  schema.fetch("properties", {}).each do |name, property|
    check_body_schema(property, spec, "#{label} property #{name}", inner.call(name.end_with?("Id") ? :id : :property), seen)
  end
  additional = schema.fetch("additionalProperties", true)
  check_body_schema(additional, spec, "#{label} additionalProperties", :nested, seen) unless additional == true
end

def multipart_parts(schema, spec)
  unless schema.is_a?(Hash) && schema["type"] == "object" && schema["properties"].is_a?(Hash)
    raise ArgumentError, "multipart request schema must be an object with properties"
  end

  required = Array(schema["required"])
  parts = schema.fetch("properties").map do |name, raw_part|
    part = fetch_ref(raw_part, spec)
    type = part.is_a?(Hash) ? part["type"] : nil
    unless %w[string integer number boolean].include?(type)
      raise ArgumentError, "unsupported multipart part #{name}: #{type.inspect}"
    end

    {
      "name" => name,
      "required" => required.include?(name),
      "type" => type,
      "format" => part["format"],
      "description" => collapse_whitespace(part["description"]),
    }.compact
  end
  unless parts.any? { |part| part["type"] == "string" && part["format"] == "binary" }
    raise ArgumentError, "multipart request requires a binary part"
  end
  parts
end

def collapse_whitespace(text)
  return nil if text.nil?

  text.gsub(/\s+/, " ").strip
end

def merged_parameters(operation, path_item, spec)
  merged = {}
  (Array(path_item["parameters"]) + Array(operation["parameters"])).each do |raw_parameter|
    parameter = fetch_ref(raw_parameter, spec)
    unless parameter.is_a?(Hash) && parameter["in"].is_a?(String) && parameter["name"].is_a?(String)
      raise ArgumentError, "operation #{operation.fetch('operationId')} has an invalid parameter"
    end
    unless %w[path query].include?(parameter["in"])
      raise ArgumentError, "operation #{operation.fetch('operationId')} has unsupported parameter location #{parameter['in'].inspect}"
    end

    key = [parameter.fetch("in"), parameter.fetch("name")]
    if merged.key?(key) && parameter_signature(merged.fetch(key)) != parameter_signature(parameter)
      raise ArgumentError, "operation #{operation.fetch('operationId')} has contradictory parameter #{key.join(':')}"
    end
    merged[key] = parameter
  end
  merged.values
end

def parameter_signature(parameter)
  parameter.select { |key, _value| %w[name in required style explode schema].include?(key) }
end

def parameter_schema(schema, spec, parameter_name)
  resolved = fetch_ref(schema || {}, spec)
  raise ArgumentError, "parameter #{parameter_name} schema must be an object" unless resolved.is_a?(Hash)

  unknown = resolved.keys - PARAMETER_SCHEMA_KEYS - DESCRIPTIVE_SCHEMA_KEYS - SCHEMA_EXTENSIONS - %w[items]
  raise ArgumentError, "parameter #{parameter_name} schema has unsupported keyword #{unknown.first}" unless unknown.empty?

  type = resolved["type"]
  supported = %w[string integer number boolean array]
  raise ArgumentError, "unsupported parameter #{parameter_name} schema type #{type.inspect}" unless supported.include?(type)

  implied = type == "integer" && resolved["format"] == "int32" ? INT32_BOUNDS : {}
  output = {}
  PARAMETER_SCHEMA_KEYS.each do |key|
    value = resolved.fetch(key) { implied[key] }
    output[key] = value unless value.nil?
  end
  output["items"] = parameter_schema(resolved["items"], spec, parameter_name) if type == "array"
  output
end

def parameter_metadata(parameter, spec)
  name = parameter.fetch("name")
  location = parameter.fetch("in")
  unknown = parameter.keys - PARAMETER_KEYS
  raise ArgumentError, "parameter #{name} has unsupported keyword #{unknown.first}" unless unknown.empty?

  style = parameter["style"] || (location == "query" ? "form" : "simple")
  resolved_schema = fetch_ref(parameter["schema"] || {}, spec)
  if location == "query" && (style == "deepObject" || resolved_schema["type"] == "object")
    raise ArgumentError,
          "unsupported query parameter #{name}: style=#{style} schema=#{resolved_schema['type']}"
  end
  schema = parameter_schema(resolved_schema, spec, name)
  explode = parameter.key?("explode") ? parameter["explode"] : style == "form"

  {
    "name" => name,
    "in" => location,
    "required" => location == "path" ? true : parameter["required"] == true,
    "description" => collapse_whitespace(parameter["description"]),
    "schema" => schema,
    "style" => style,
    "explode" => explode,
  }.compact
end

def operation_parameter_metadata(operation, path_item, spec)
  merged_parameters(operation, path_item, spec).map { |parameter| parameter_metadata(parameter, spec) }
end

def pagination_metadata(operation, parameters)
  raw = operation["x-plaky115-pagination"]
  return nil unless raw
  unless raw.is_a?(Hash) && raw["kind"] == "pageNumber"
    raise ArgumentError, "operation #{operation.fetch('operationId')} pagination must use kind pageNumber"
  end
  %w[pageParameter sizeParameter resultsPointer hasMorePointer].each do |key|
    value = raw[key]
    raise ArgumentError, "operation #{operation.fetch('operationId')} pagination #{key} is required" unless value.is_a?(String) && !value.empty?
  end
  if raw.fetch("pageParameter") == raw.fetch("sizeParameter")
    raise ArgumentError, "operation #{operation.fetch('operationId')} pagination inputs must be distinct"
  end

  inputs = %w[pageParameter sizeParameter].map do |key|
    name = raw.fetch(key)
    matches = parameters.select { |parameter| parameter["in"] == "query" && parameter["name"] == name }
    raise ArgumentError, "operation #{operation.fetch('operationId')} pagination #{key} does not resolve to one query parameter" unless matches.length == 1

    matches.first
  end
  {
    "kind" => raw.fetch("kind"),
    "pageParameter" => raw.fetch("pageParameter"),
    "sizeParameter" => raw.fetch("sizeParameter"),
    "resultsPointer" => raw.fetch("resultsPointer"),
    "hasMorePointer" => raw.fetch("hasMorePointer"),
    "inputs" => inputs,
  }
end

def generic_parameters(parameters, pagination)
  excluded = Array(pagination && pagination["inputs"]).map { |parameter| [parameter["in"], parameter["name"]] }
  parameters.reject { |parameter| excluded.include?([parameter["in"], parameter["name"]]) }
end

def query_parameters(parameters, pagination)
  excluded = Array(pagination && pagination["inputs"]).map { |parameter| [parameter["in"], parameter["name"]] }
  parameters
    .select { |parameter| parameter["in"] == "query" }
    .reject { |parameter| excluded.include?([parameter["in"], parameter["name"]]) }
    .map do |parameter|
      schema = parameter.fetch("schema")
      entry = {
        "name" => parameter.fetch("name"),
        "required" => parameter.fetch("required"),
        "description" => parameter["description"],
        "schema" => schema,
        "style" => parameter.fetch("style"),
        "explode" => parameter.fetch("explode"),
      }.compact
      entry["array"] = true if schema["type"] == "array"
      entry
    end
end

def validate_unique_metadata!(operations)
  {
    "operationId" => operations.map { |operation| operation["operationId"] },
    "MCP name" => operations.map { |operation| operation["mcpName"] }.compact,
  }.each do |label, values|
    duplicate = values.group_by(&:itself).find { |_value, entries| entries.length > 1 }&.first
    raise ArgumentError, "duplicate #{label}: #{duplicate}" if duplicate
  end
end

# An extension the generator does not know is a misspelling until proven otherwise: skipping it
# would drop the descriptor it was meant to produce from every generated surface without a word.
def unknown_extension!(key, place)
  raise ArgumentError, "unknown extension #{key} #{place}"
end

def validate_operation_extensions!(operation)
  place = "on operation #{operation['operationId']}"
  operation.each do |key, value|
    next unless key.is_a?(String) && key.start_with?(EXTENSION_PREFIX)

    unknown_extension!(key, place) unless OPERATION_EXTENSIONS.key?(key)
    allowed = OPERATION_EXTENSIONS.fetch(key)
    next unless allowed && value.is_a?(Hash)

    unknown = value.keys.map(&:to_s) - allowed
    # x-plaky115-mcp.description has its own message, in operation_description.
    unknown -= ["description"] if key == "x-plaky115-mcp"
    raise ArgumentError, "unknown key #{unknown.first} in #{key} #{place}" unless unknown.empty?
  end
end

# Everything that is not an operation object: the document root, path items, parameters, responses and schemas.
def validate_nested_extensions!(node, pointer)
  case node
  when Hash
    node.each do |key, value|
      if key.is_a?(String) && key.start_with?(EXTENSION_PREFIX)
        unknown_extension!(key, "at #{pointer}") unless SCHEMA_EXTENSIONS.include?(key)
        next
      end
      validate_nested_extensions!(value, "#{pointer}/#{key.to_s.gsub('~', '~0').gsub('/', '~1')}")
    end
  when Array
    node.each_with_index { |value, index| validate_nested_extensions!(value, "#{pointer}/#{index}") }
  end
end

def validate_extensions!(spec)
  spec.each do |key, value|
    if key.is_a?(String) && key.start_with?(EXTENSION_PREFIX)
      unknown_extension!(key, "at #") unless SCHEMA_EXTENSIONS.include?(key)
    elsif key != "paths"
      validate_nested_extensions!(value, "#/#{key}")
    end
  end
  spec.fetch("paths").each do |path, path_item|
    pointer = "#/paths/#{path.gsub('~', '~0').gsub('/', '~1')}"
    next validate_nested_extensions!(path_item, pointer) unless path_item.is_a?(Hash)

    path_item.each do |method, operation|
      unless HTTP_METHODS.include?(method) && operation.is_a?(Hash)
        validate_nested_extensions!({ method => operation }, pointer)
        next
      end
      validate_operation_extensions!(operation)
      operation.each do |key, value|
        next if key.is_a?(String) && key.start_with?(EXTENSION_PREFIX)

        validate_nested_extensions!(value, "#{pointer}/#{method}/#{key}")
      end
    end
  end
end

def generate_metadata(source, source_label = nil)
  spec = load_yaml(source)
  validate_extensions!(spec)
  operations = []
  examples = {}

  spec.fetch("paths").each do |path, path_item|
    path_item.each do |method, operation|
      next unless HTTP_METHODS.include?(method)

      operation_id = operation.fetch("operationId")
      usage_example = operation["x-plaky115-usage-example"]
      semantics = operation_semantics(operation, method)
      parameters = operation_parameter_metadata(operation, path_item, spec)
      pagination = pagination_metadata(operation, parameters)
      success = success_metadata(operation.merge("method" => method), spec)

      entry = {
        "operationId" => operation_id,
        "method" => method.upcase,
        "path" => path,
        "summary" => operation["summary"],
        "description" => operation_description(operation),
        "mcpName" => semantics["mcpName"],
        "mcpTitle" => semantics["mcpTitle"],
        "scopes" => semantics.fetch("scopes"),
        "readOnly" => semantics.fetch("readOnly"),
        "destructive" => semantics.fetch("destructive"),
        "destructiveHint" => semantics.fetch("destructiveHint"),
        "idempotent" => semantics.fetch("idempotent"),
        "openWorld" => semantics.fetch("openWorld"),
        "list" => list_operation?(operation, success, spec),
        "mutation" => !semantics.fetch("readOnly"),
        "request" => request_metadata(operation, spec),
        "success" => success,
        "confirmation" => semantics["confirmation"],
        "compactKind" => semantics["compactKind"],
        "sensitiveOutput" => semantics["sensitiveOutput"],
      }

      generic = generic_parameters(parameters, pagination)
      entry["parameters"] = generic unless generic.empty?
      if pagination
        entry["pagination"] = pagination
      end

      query = query_parameters(parameters, pagination)
      entry["query"] = query unless query.empty?

      operations << entry
      examples[operation_id] = usage_example if usage_example
    end
  end
  validate_unique_metadata!(operations)

  {
    "descriptorVersion" => 2,
    "generatedAt" => "deterministic",
    "source" => source_label || (source == SOURCE ? "openapi/plaky115-dx.openapi.yaml" : source),
    "operations" => operations,
    "paths" => operations.map { |operation| operation.slice("method", "path", "operationId") },
    "scopes" => operations.each_with_object({}) { |operation, out| out[operation.fetch("operationId")] = operation.fetch("scopes") },
    "listEndpoints" => operations.select { |operation| operation.fetch("list") }.map { |operation| operation.fetch("operationId") },
    "mutations" => operations.select { |operation| operation.fetch("mutation") }.map { |operation| operation.fetch("operationId") },
    "destructive" => operations.select { |operation| operation.fetch("destructive") }.map { |operation| operation.fetch("operationId") },
    "examples" => examples,
  }
end

def parse_options(argv)
  options = { source: SOURCE, out: OUT, source_label: nil }
  OptionParser.new do |parser|
    parser.on("--source PATH") { |path| options[:source] = path }
    parser.on("--out PATH") { |path| options[:out] = path }
    parser.on("--source-label LABEL") { |label| options[:source_label] = label }
  end.parse!(argv)
  options
end

if $PROGRAM_NAME == __FILE__
  begin
    options = parse_options(ARGV)
    payload = generate_metadata(options.fetch(:source), options[:source_label])
    formatted = JSON.pretty_generate(payload).gsub(/\[\s*\]/, "[]")
    FileUtils.mkdir_p(File.dirname(options.fetch(:out)))
    File.write(options.fetch(:out), "#{formatted}\n")
  rescue StandardError => e
    warn "generate-operation-metadata: #{e.message}"
    exit 1
  end
end
