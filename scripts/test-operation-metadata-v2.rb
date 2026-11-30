#!/usr/bin/env ruby
# frozen_string_literal: true

require "json"
require "fileutils"
require "minitest/autorun"
require "open3"
require "tmpdir"
require "yaml"

ROOT = File.expand_path("..", __dir__)
GENERATOR = File.join(ROOT, "scripts/generate-operation-metadata.rb")
FIXTURES = File.join(ROOT, "test/fixtures/openapi")

class OperationMetadataV2Test < Minitest::Test
  def test_generated_json_compacts_empty_arrays_across_json_gem_versions
    Dir.mktmpdir("plaky115-metadata-format-") do |dir|
      out = File.join(dir, "metadata.json")
      _stdout, stderr, status = Open3.capture3("ruby", GENERATOR, "--source", File.join(ROOT, "openapi/plaky115-dx.openapi.yaml"), "--out", out)

      assert status.success?, stderr
      refute_match(/\[\n\s*\]/, File.read(out))
    end
  end

  def test_semantics_all_35_are_exact_and_explicit
    metadata = generate(File.join(ROOT, "openapi/plaky115-dx.openapi.yaml"))
    operations = metadata.fetch("operations")
    assert_equal 35, operations.length
    expected_compact = {
      "listSpaces" => "space", "getSpace" => "space",
      "listBoards" => "board", "getBoard" => "board",
      "listItems" => "item", "createItem" => "item", "getItem" => "item",
      "listSubitems" => "item", "updateItemField" => "item", "updateItemFields" => "item",
      "listItemComments" => "comment", "createItemComment" => "comment", "updateItemComment" => "comment",
      "listItemGroups" => "itemGroup", "getItemGroup" => "itemGroup",
      "createItemGroup" => "itemGroup", "updateItemGroup" => "itemGroup",
      "uploadItemFile" => "itemFile", "listItemFiles" => "itemFile",
      "getItemFile" => "itemFile", "updateItemFile" => "itemFile",
      "getItemFileDownload" => "downloadLink", "moveItemToGroup" => "item",
    }
    destructive = %w[deleteItem deleteItemComment deleteItemGroup archiveItemGroup deleteItemFile overrideSubscriptions]
    additive = %w[createItem createItemComment createItemGroup uploadItemFile]
    # The hint is true only where a live repeat left the read-back unchanged (2026-11-29): a repeated
    # move changed the item's ranking, and a repeated comment update with the same text changed updatedAt.
    repeatable = operations.map { |operation| operation.fetch("operationId") } - additive - %w[moveItemToGroup updateItemComment]
    operations.each do |operation|
      id = operation.fetch("operationId")
      assert operation.key?("request"), "#{id} request"
      assert operation.key?("success"), "#{id} success"
      assert_equal expected_compact.fetch(id, "raw"), operation.fetch("compactKind"), id
      assert_equal destructive.include?(id) ? "destructive" : "none", operation.fetch("confirmation"), id
      assert_equal destructive.include?(id), operation.fetch("destructive"), id
      assert_equal destructive.include?(id), operation.fetch("scopes").include?("destructive"), id
      assert_equal operation.fetch("mutation") && !additive.include?(id), operation.fetch("destructiveHint"), id
      assert_equal repeatable.include?(id), operation.fetch("idempotent"), id
      assert_equal id == "getItemFileDownload", operation.fetch("sensitiveOutput"), id
      refute operation.key?("bodyRequired"), id
      assert_match(/\Aplaky_[a-z0-9_]+\z/, operation.fetch("mcpName"), id)
      refute_empty operation.fetch("mcpTitle"), id
      refute_empty operation.fetch("scopes"), id
    end
  end

  def test_description_reaches_metadata_with_the_live_verified_safety_semantics
    descriptions = generate(File.join(ROOT, "openapi/plaky115-dx.openapi.yaml")).fetch("operations")
                     .to_h { |operation| [operation.fetch("operationId"), operation["description"]] }
    assert_equal 35, descriptions.length
    descriptions.each do |id, description|
      assert_kind_of String, description, id
      assert_includes 20..300, description.length, id
      refute_match(/\s{2,}|\A\s|\s\z/, description, id)
    end

    dependency = /DEPENDENCY field values are read-only \(HTTP 400 ILLEGAL_ATTRIBUTE_VALUE\)\./
    color = /color is required because the API answers HTTP 500 without it\./
    {
      "deleteItemGroup" => [/Delete one Plaky item group and every item in it\./],
      "archiveItemGroup" => [/no public unarchive/, /no longer listed or readable \(404\)/, /cannot be updated \(403\)/, /can still be deleted/],
      "updateItemField" => [/Replace the stored value/, /\{"value": null\} clears it/, /STATUS, LINK and TIMELINE fields reject null/, dependency],
      "updateItemFields" => [/atomic: one unknown field rejects the whole request/, /field key or title/, dependency],
      "overrideSubscriptions" => [/Replace all subscribers/, /Empty arrays remove everyone\./],
      "createItemGroup" => [color],
      "updateItemGroup" => [color],
      "createItem" => [dependency],
      "moveItemToGroup" => [/Each call repositions the item: its ranking changes even when it is already in the destination group\./],
      "updateItemComment" => [/A repeat with the same text still moves updatedAt\./],
    }.each do |id, patterns|
      patterns.each { |pattern| assert_match pattern, descriptions.fetch(id), id }
    end

    # pageSize 1000 was accepted and 1001 rejected on all seven paged operations, so all seven say the same thing.
    paged = %w[listSpaces listBoards listItems listItemGroups listSubitems listTeams listUsers]
    descriptions.each do |id, description|
      assert_equal paged.include?(id), description.end_with?(" The API rejected pageSize above 1000 on 2026-11-29."), id
      refute_includes description, "Other list operations", id
    end
  end

  def test_field_and_subscription_requests_require_their_body_properties
    operations = generate(File.join(ROOT, "openapi/plaky115-dx.openapi.yaml")).fetch("operations")
    required = operations.to_h { |operation| [operation.fetch("operationId"), operation.dig("request", "requiredProperties")] }
    assert_equal ["value"], required.fetch("updateItemField")
    assert_equal %w[userIds teamIds], required.fetch("overrideSubscriptions")
    # The multi-field update stays open: {} is a valid no-op for the API and for the toolkit.
    assert_equal [], required.fetch("updateItemFields")
  end

  def test_request_names_the_body_properties_that_are_arrays_of_int64_ids
    operations = generate(File.join(ROOT, "openapi/plaky115-dx.openapi.yaml")).fetch("operations")
    arrays = operations.to_h { |operation| [operation.fetch("operationId"), operation.dig("request", "idArrayProperties")] }.compact
    assert_equal({
      "createItem" => %w[subscribedTeamIds subscribedUserIds],
      "overrideSubscriptions" => %w[teamIds userIds],
    }, arrays)

    # The schema type decides, never the property name.
    spec = fixture("metadata-json.yaml")
    spec["components"]["schemas"]["WatcherId"] = { "type" => "integer", "format" => "int64" }
    spec.dig("components", "schemas", "WidgetInput", "properties").merge!(
      "watchers" => { "type" => "array", "items" => { "$ref" => "#/components/schemas/WatcherId" } },
      "tagIds" => { "type" => "array", "items" => { "type" => "string" } },
      "countIds" => { "type" => "array", "items" => { "type" => "integer", "format" => "int32" } },
    )
    assert_equal ["watchers"], generate_document(spec).dig("operations", 0, "request", "idArrayProperties")
  end

  def test_request_names_the_body_properties_that_are_file_names
    operations = generate(File.join(ROOT, "openapi/plaky115-dx.openapi.yaml")).fetch("operations")
    names = operations.to_h { |operation| [operation.fetch("operationId"), operation.dig("request", "fileNameProperties")] }.compact
    assert_equal({ "updateItemFile" => ["name"] }, names)

    spec = fixture("metadata-json.yaml")
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    spec.dig("components", "schemas", "WidgetInput", "properties")["size"] = { "type" => "integer" }
    operation["x-plaky115-file-name-properties"] = ["title"]
    assert_equal ["title"], generate_document(spec).dig("operations", 0, "request", "fileNameProperties")
    [[], "title", ["title", "title"], ["missing"], ["size"]].each do |value|
      operation["x-plaky115-file-name-properties"] = value
      _stdout, stderr, status = run_generator_document(spec)
      refute status.success?, value.inspect
      assert_match(/x-plaky115-file-name-properties must name distinct string properties of the JSON request body/, stderr)
    end
  end

  # A misspelt extension used to be skipped without a word, so the descriptor it should have produced
  # was silently missing from every generated surface.
  def test_a_misspelt_extension_in_a_scratch_overlay_stops_generation
    overlay = File.read(File.join(ROOT, "overlays/plaky115-dx.overlay.yaml"))
    mcp_line = "        name: plaky_update_item_file\n"
    {
      ["x-plaky115-file-name-properties: [name]", "x-plaky115-file-name-propertys: [name]"] =>
        /unknown extension x-plaky115-file-name-propertys on operation updateItemFile/,
      ["x-plaky115-filename-policy:", "x-plaky115-filename-polcy:"] =>
        /unknown extension x-plaky115-filename-polcy on operation uploadItemFile/,
      [mcp_line, "#{mcp_line}        idempotentHnt: true\n"] =>
        /unknown key idempotentHnt in x-plaky115-mcp on operation updateItemFile/,
      ["        evidence: conservative-local-policy", "        evidence: conservative-local-policy\n        maxBytes: 255"] =>
        /unknown key maxBytes in x-plaky115-filename-policy on operation uploadItemFile/,
      ["x-plaky115-evidence: unverified", "x-plaky115-evidense: unverified"] =>
        %r{unknown extension x-plaky115-evidense at #/components/schemas/UserDetails/properties/customFields},
    }.each do |(from, to), message|
      assert_equal 1, overlay.scan(from).length, from
      Dir.mktmpdir("plaky115-scratch-overlay-") do |dir|
        scratch = File.join(dir, "overlay.yaml")
        applied = File.join(dir, "applied.yaml")
        File.write(scratch, overlay.sub(from, to))
        _stdout, stderr, status = Open3.capture3(
          "ruby", File.join(ROOT, "scripts/apply-overlay.rb"), "--source", File.join(ROOT, "api-1.yaml"), "--overlay", scratch, "--out", applied,
        )
        assert status.success?, stderr
        _stdout, stderr, status = run_generator(applied)
        refute status.success?, to
        assert_match message, stderr
      end
    end
  end

  def test_every_extension_key_is_known_where_it_stands
    accepted = method_fixture("post", {}, {
      "x-plaky115-usage-example" => { "title" => "t", "description" => "d", "position" => 1, "request" => { "x-plaky115-any" => 1 }, "response" => {} },
    })
    accepted.dig("components", "schemas", "WidgetInput")["x-plaky115-evidence"] = "unverified"
    accepted.dig("components", "schemas", "WidgetInput", "properties", "title")["x-plaky115-unknown-attribute-type"] = true
    assert_equal 1, generate_document(accepted).fetch("operations").length

    operation = ->(spec) { spec.dig("paths", "/fixture/widgets/{widgetId}", "post") }
    schema = ->(spec) { spec.dig("components", "schemas", "WidgetInput") }
    {
      /unknown extension x-plaky115-confirm on operation fixtureCreateWidget/ => ->(spec) { operation.call(spec)["x-plaky115-confirm"] = "none" },
      # A schema extension on an operation, and an operation extension on a schema, are both out of place.
      /unknown extension x-plaky115-evidence on operation fixtureCreateWidget/ => ->(spec) { operation.call(spec)["x-plaky115-evidence"] = "unverified" },
      %r{unknown extension x-plaky115-confirmation at #/components/schemas/WidgetInput} => ->(spec) { schema.call(spec)["x-plaky115-confirmation"] = "none" },
      %r{unknown extension x-plaky115-mcp at #/paths/~1fixture~1widgets~1\{widgetId\}} =>
        ->(spec) { spec.dig("paths", "/fixture/widgets/{widgetId}")["x-plaky115-mcp"] = {} },
      %r{unknown extension x-plaky115-note at #/paths/~1fixture~1widgets~1\{widgetId\}/post/responses/200} =>
        ->(spec) { operation.call(spec).fetch("responses").fetch("200")["x-plaky115-note"] = "n" },
      /unknown extension x-plaky115-root at #/ => ->(spec) { spec["x-plaky115-root"] = true },
      /unknown key readonlyHint in x-plaky115-mcp on operation fixtureCreateWidget/ => ->(spec) { operation.call(spec).fetch("x-plaky115-mcp")["readonlyHint"] = false },
      /unknown key path in x-plaky115-usage-example on operation fixtureCreateWidget/ =>
        ->(spec) { operation.call(spec)["x-plaky115-usage-example"] = { "title" => "t", "path" => "/x" } },
      /unknown key pageParam in x-plaky115-pagination on operation fixtureCreateWidget/ =>
        ->(spec) { operation.call(spec)["x-plaky115-pagination"] = { "kind" => "pageNumber", "pageParam" => "page" } },
    }.each do |message, change|
      spec = semantic_fixture
      change.call(spec)
      _stdout, stderr, status = run_generator_document(spec)
      refute status.success?, message.source
      assert_match message, stderr
    end
  end

  def test_description_has_one_source_per_operation
    spec = semantic_fixture
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation["description"] = "Create one\n  fixture widget."
    assert_equal "Create one fixture widget.", generate_document(spec).dig("operations", 0, "description")

    operation.fetch("x-plaky115-mcp")["description"] = "A second description."
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/x-plaky115-mcp\.description is not supported; the operation description is the single source/, stderr)

    operation.fetch("x-plaky115-mcp").delete("description")
    ["", "   ", nil, 7].each do |value|
      operation["description"] = value
      _stdout, stderr, status = run_generator_document(spec)
      refute status.success?, value.inspect
      assert_match(/operation description is required/, stderr)
    end
  end

  def test_semantics_reject_invalid_compact_confirmation_and_sensitive_values
    spec = semantic_fixture
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    {
      "x-plaky115-compact-kind" => ["invalid", /invalid compact kind/],
      "x-plaky115-confirmation" => ["sometimes", /invalid confirmation/],
      "x-plaky115-sensitive-output" => ["false", /sensitive output must be boolean/],
    }.each do |field, (value, message)|
      changed = Marshal.load(Marshal.dump(spec))
      changed.dig("paths", "/fixture/widgets/{widgetId}", "post")[field] = value
      _stdout, stderr, status = run_generator_document(changed)
      refute status.success?
      assert_match message, stderr
    end
    assert_equal "item", generate_document(spec).dig("operations", 0, "compactKind")
    assert_equal false, operation.fetch("x-plaky115-sensitive-output")
  end

  def test_semantics_require_mcp_fields_and_destructive_consistency
    spec = semantic_fixture
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation.fetch("x-plaky115-mcp").delete("title")
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/MCP title is required/, stderr)

    spec = semantic_fixture
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation.fetch("x-plaky115-mcp")["destructiveHint"] = true
    overwrite = generate_document(spec).dig("operations", 0)
    assert_equal [true, false, ["write"], "none"],
                 overwrite.values_at("destructiveHint", "destructive", "scopes", "confirmation")

    operation.fetch("x-plaky115-mcp")["scopes"] << "destructive"
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/destructive scope and destructive confirmation must be declared together/, stderr)

    operation["x-plaky115-confirmation"] = "destructive"
    assert_equal [true, true], generate_document(spec).dig("operations", 0).values_at("destructiveHint", "destructive")

    operation.fetch("x-plaky115-mcp")["scopes"].delete("destructive")
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/destructive scope and destructive confirmation must be declared together/, stderr)
  end

  def test_semantics_bind_read_only_and_scopes_to_the_http_method
    rejected = {
      "write annotated read-only" => [
        "post", { "readOnlyHint" => true, "idempotentHint" => true, "scopes" => ["read"] }, {},
        /readOnlyHint must be true exactly for GET/,
      ],
      "read annotated as a mutation" => [
        "get", { "readOnlyHint" => false, "scopes" => ["write"] }, {},
        /readOnlyHint must be true exactly for GET/,
      ],
      "write mounted under the read scope" => [
        "post", { "scopes" => %w[read write] }, {},
        /mutation requires the write scope without the read scope/,
      ],
      "write without the write scope" => [
        "post", { "scopes" => ["destructive"], "destructiveHint" => true },
        { "x-plaky115-confirmation" => "destructive" },
        /mutation requires the write scope without the read scope/,
      ],
      "read with an extra scope" => [
        "get", { "readOnlyHint" => true, "idempotentHint" => true, "scopes" => %w[read write] }, {},
        /read-only operation requires exactly the read scope/,
      ],
      "non-destructive DELETE" => [
        "delete", {}, {},
        /DELETE operation must be destructive/,
      ],
      "DELETE with the hint but without the destructive scope" => [
        "delete", { "destructiveHint" => true }, {},
        /DELETE operation must be destructive/,
      ],
      "read annotated as destructive" => [
        "get", { "readOnlyHint" => true, "destructiveHint" => true, "idempotentHint" => true, "scopes" => ["read"] }, {},
        /destructiveHint must be false for a read-only operation/,
      ],
      "destructive scope without the destructive hint" => [
        "post", { "scopes" => %w[write destructive] }, {},
        /destructive scope requires destructiveHint/,
      ],
      "unknown scope" => [
        "post", { "scopes" => %w[write admin] }, {},
        /unknown MCP scope admin/,
      ],
    }
    rejected.each do |label, (method, mcp, extensions, message)|
      _stdout, stderr, status = run_generator_document(method_fixture(method, mcp, extensions))
      refute status.success?, "#{label} must not generate metadata"
      assert_match message, stderr, label
    end

    read = generate_document(method_fixture("get", { "readOnlyHint" => true, "idempotentHint" => true, "scopes" => ["read"] }))
    assert_equal [true, false, ["read"]], read.dig("operations", 0).values_at("readOnly", "mutation", "scopes")
    delete = generate_document(method_fixture(
      "delete", { "destructiveHint" => true, "idempotentHint" => true, "scopes" => %w[write destructive] },
      { "x-plaky115-confirmation" => "destructive" },
    ))
    assert_equal [false, true, true, true],
                 delete.dig("operations", 0).values_at("readOnly", "mutation", "destructive", "destructiveHint")
  end

  def test_semantics_reject_duplicate_mcp_names_and_operation_ids
    spec = semantic_fixture
    first = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    spec.fetch("paths")["/fixture/other"] = { "post" => Marshal.load(Marshal.dump(first)) }
    spec.dig("paths", "/fixture/other", "post")["operationId"] = "otherOperation"
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/duplicate MCP name/, stderr)

    spec.dig("paths", "/fixture/other", "post", "x-plaky115-mcp")["name"] = "plaky_other_operation"
    spec.dig("paths", "/fixture/other", "post")["operationId"] = first.fetch("operationId")
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/duplicate operationId/, stderr)
  end

  def test_success_200_and_201_json_objects_include_schema_refs_and_roots
    json = generate(File.join(FIXTURES, "metadata-json.yaml")).fetch("operations").fetch(0)
    assert_equal({
      "status" => 200,
      "kind" => "json-object",
      "mediaType" => "application/json",
      "schemaRef" => "#/components/schemas/Widget",
      "rootKind" => "object",
      "requiredProperties" => [],
      "createdIdPointer" => "$.id",
    }, json.fetch("success"))

    multipart = generate(File.join(FIXTURES, "metadata-multipart.yaml")).fetch("operations").fetch(0)
    assert_equal 201, multipart.dig("success", "status")
    assert_equal "json-object", multipart.dig("success", "kind")
    assert_equal "#/components/schemas/File", multipart.dig("success", "schemaRef")
    assert_equal "object", multipart.dig("success", "rootKind")
    assert_equal [], multipart.dig("success", "requiredProperties")
    assert_equal "$.id", multipart.dig("success", "createdIdPointer")
  end

  def test_success_bare_array_is_list_and_bodyless_put_is_void
    array = generate(File.join(FIXTURES, "metadata-array.yaml")).fetch("operations").fetch(0)
    assert_equal({
      "status" => 200,
      "kind" => "json-array",
      "mediaType" => "application/json",
      "rootKind" => "array",
    }, array.fetch("success"))
    assert_equal true, array.fetch("list")

    bodyless = generate(File.join(FIXTURES, "metadata-bodyless-put.yaml")).fetch("operations").fetch(0)
    assert_equal({ "status" => 200, "kind" => "void" }, bodyless.fetch("success"))
  end

  def test_success_204_and_205_are_void
    spec = fixture("metadata-json.yaml")
    responses = spec.dig("paths", "/fixture/widgets/{widgetId}", "post", "responses")
    responses.clear
    responses["204"] = { "description" => "No content" }
    assert_equal({ "status" => 204, "kind" => "void" },
                 generate_document(spec).dig("operations", 0, "success"))
    responses.clear
    responses["205"] = { "description" => "Reset content", "content" => { "application/json" => { "schema" => { "type" => "object" } } } }
    assert_equal({ "status" => 205, "kind" => "void" },
                 generate_document(spec).dig("operations", 0, "success"))
  end

  def test_success_multiple_compatible_uses_lowest_status
    spec = fixture("metadata-json.yaml")
    responses = spec.dig("paths", "/fixture/widgets/{widgetId}", "post", "responses")
    responses["201"] = Marshal.load(Marshal.dump(responses.fetch("200")))
    success = generate_document(spec).dig("operations", 0, "success")
    assert_equal 200, success.fetch("status")
    assert_equal [200, 201], success.fetch("statuses")
  end

  def test_success_incompatible_shapes_require_explicit_selection
    source = File.join(FIXTURES, "metadata-invalid-success-shapes.yaml")
    _stdout, stderr, status = run_generator(source)
    refute status.success?
    assert_match(/incompatible successful response kinds/, stderr)

    spec = fixture("metadata-invalid-success-shapes.yaml")
    spec.dig("paths", "/fixture/ambiguous-success", "get")["x-plaky115-success-status"] = 206
    selected = generate_document(spec).fetch("operations").fetch(0)
    assert_equal 206, selected.dig("success", "status")
    assert_equal "json-array", selected.dig("success", "kind")
  end

  def test_success_unresolved_response_schema_fails
    spec = fixture("metadata-json.yaml")
    spec.dig("paths", "/fixture/widgets/{widgetId}", "post", "responses", "200", "content",
             "application/json")["schema"] = { "$ref" => "#/components/schemas/MissingResponse" }
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/key not found.*MissingResponse/, stderr)
  end

  def test_request_bodyless_put_is_explicit_none
    operation = generate(File.join(FIXTURES, "metadata-bodyless-put.yaml")).fetch("operations").fetch(0)
    assert_equal({ "kind" => "none", "required" => false }, operation.fetch("request"))
  end

  def test_request_json_required_optional_and_schema_ref
    spec = fixture("metadata-json.yaml")
    operation = generate_document(spec).fetch("operations").fetch(0)
    assert_equal({
      "kind" => "json",
      "required" => true,
      "mediaType" => "application/json",
      "schemaRef" => "#/components/schemas/WidgetInput",
      "rootKind" => "object",
      "requiredProperties" => ["title"],
      "requiredScalarSchemas" => { "title" => { "type" => "string" } },
      "allowEmptyObject" => false,
    }, operation.fetch("request"))

    spec.dig("paths", "/fixture/widgets/{widgetId}", "post", "requestBody")["required"] = false
    optional = generate_document(spec).fetch("operations").fetch(0)
    assert_equal false, optional.fetch("request").fetch("required")
  end

  def test_request_multipart_emits_binary_parts_not_json
    spec = fixture("metadata-multipart.yaml")
    spec.dig("paths", "/fixture/widgets/{widgetId}/files", "post", "requestBody", "content",
             "multipart/form-data", "schema", "properties", "file")["description"] = "Fixture bytes"
    operation = generate_document(spec).fetch("operations").fetch(0)
    assert_equal "multipart", operation.dig("request", "kind")
    assert_equal "multipart/form-data", operation.dig("request", "mediaType")
    assert_equal "object", operation.dig("request", "rootKind")
    assert_equal ["file"], operation.dig("request", "requiredProperties")
    assert_equal false, operation.dig("request", "allowEmptyObject")
    assert_equal [{
      "name" => "file",
      "required" => true,
      "type" => "string",
      "format" => "binary",
      "description" => "Fixture bytes",
    }], operation.dig("request", "parts")
    refute_equal "json", operation.dig("request", "kind")
  end

  def test_request_ambiguous_media_requires_explicit_selection
    source = File.join(FIXTURES, "metadata-invalid-request-media.yaml")
    _stdout, stderr, status = run_generator(source)
    refute status.success?
    assert_match(/multiple supported request media types/, stderr)

    spec = fixture("metadata-invalid-request-media.yaml")
    spec.dig("paths", "/fixture/ambiguous-request", "post")["x-plaky115-request-media-type"] = "application/json"
    selected = generate_document(spec).fetch("operations").fetch(0)
    assert_equal "json", selected.dig("request", "kind")
  end

  def test_request_multipart_requires_binary_and_rejects_nested_object_parts
    spec = fixture("metadata-multipart.yaml")
    file_schema = spec.dig("paths", "/fixture/widgets/{widgetId}/files", "post", "requestBody", "content",
                           "multipart/form-data", "schema", "properties", "file")
    file_schema["format"] = "text"
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/multipart request requires a binary part/, stderr)

    file_schema.replace("type" => "object", "properties" => { "nested" => { "type" => "string" } })
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/unsupported multipart part file.*object/, stderr)
  end

  def test_request_unresolved_schema_ref_fails
    spec = fixture("metadata-json.yaml")
    spec.dig("paths", "/fixture/widgets/{widgetId}", "post", "requestBody", "content",
             "application/json")["schema"] = { "$ref" => "#/components/schemas/Missing" }
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/key not found.*Missing/, stderr)
  end

  def test_parameter_metadata_is_contract_derived_and_typed
    metadata = generate(File.join(FIXTURES, "metadata-json.yaml"))
    operation = metadata.fetch("operations").fetch(0)
    widget_id, labels = operation.fetch("parameters")

    assert_equal({
      "name" => "widgetId",
      "in" => "path",
      "required" => true,
      "schema" => { "type" => "integer", "format" => "int64" },
      "style" => "simple",
      "explode" => false,
    }, widget_id)
    assert_equal "labels", labels.fetch("name")
    assert_equal "query", labels.fetch("in")
    assert_equal false, labels.fetch("required")
    assert_equal "Labels used to filter fixture widgets.", labels.fetch("description")
    assert_equal "form", labels.fetch("style")
    assert_equal true, labels.fetch("explode")
    assert_equal({
      "type" => "array",
      "default" => ["alpha"],
      "items" => { "type" => "string", "enum" => %w[alpha beta] },
    }, labels.fetch("schema"))
    assert_equal [{
      "name" => "labels",
      "required" => false,
      "description" => "Labels used to filter fixture widgets.",
      "schema" => {
        "type" => "array",
        "default" => ["alpha"],
        "items" => { "type" => "string", "enum" => %w[alpha beta] },
      },
      "style" => "form",
      "explode" => true,
      "array" => true,
    }],
                 operation.fetch("query")
  end

  def test_parameter_pagination_inputs_retain_schema_but_leave_generic_parameters
    spec = fixture("metadata-json.yaml")
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation["parameters"] << {
      "name" => "page",
      "in" => "query",
      "schema" => { "type" => "integer", "format" => "int32", "default" => 1 },
    }
    operation["parameters"] << {
      "name" => "pageSize",
      "in" => "query",
      "schema" => { "type" => "integer", "format" => "int32", "default" => 50 },
    }
    operation["x-plaky115-pagination"] = {
      "kind" => "pageNumber",
      "pageParameter" => "page",
      "sizeParameter" => "pageSize",
      "resultsPointer" => "$.data",
      "hasMorePointer" => "$.hasMore",
    }
    metadata = generate_document(spec)
    generated = metadata.fetch("operations").fetch(0)
    assert_equal %w[widgetId labels], generated.fetch("parameters").map { |parameter| parameter.fetch("name") }
    assert_equal({
      "kind" => "pageNumber",
      "pageParameter" => "page",
      "sizeParameter" => "pageSize",
      "resultsPointer" => "$.data",
      "hasMorePointer" => "$.hasMore",
      "inputs" => [{
      "name" => "page",
      "in" => "query",
      "required" => false,
      "schema" => { "type" => "integer", "format" => "int32", "default" => 1, "minimum" => -2147483648, "maximum" => 2147483647 },
      "style" => "form",
      "explode" => true,
      }, {
        "name" => "pageSize",
        "in" => "query",
        "required" => false,
        "schema" => { "type" => "integer", "format" => "int32", "default" => 50, "minimum" => -2147483648, "maximum" => 2147483647 },
        "style" => "form",
        "explode" => true,
      }],
    }, generated.fetch("pagination"))
  end

  def test_parameter_int32_format_bounds_are_explicit_for_every_accepted_operation
    metadata = generate(File.join(ROOT, "openapi/plaky115-dx.openapi.yaml"))
    int32 = metadata.fetch("operations").flat_map do |operation|
      (Array(operation["parameters"]) + Array(operation.dig("pagination", "inputs")))
        .select { |parameter| parameter.dig("schema", "format") == "int32" }
        .map { |parameter| [operation.fetch("operationId"), parameter.fetch("name"), parameter.fetch("schema")] }
    end
    refute_empty int32
    int32.each do |id, name, schema|
      assert_equal [1, 2147483647], schema.values_at("minimum", "maximum"), "#{id}.#{name}"
    end
  end

  def test_parameter_local_refs_unescape_json_pointer_and_detect_cycles
    spec = fixture("metadata-json.yaml")
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation["parameters"] = [{ "$ref" => "#/components/parameters/Query~1Label~0Filter" }]
    spec.fetch("components")["parameters"] = {
      "Query/Label~Filter" => {
        "name" => "label",
        "in" => "query",
        "schema" => { "type" => "string" },
      },
    }
    generated = generate_document(spec).fetch("operations").fetch(0)
    assert_equal "label", generated.fetch("parameters").fetch(0).fetch("name")

    spec.fetch("components").fetch("parameters")["Query/Label~Filter"] = {
      "$ref" => "#/components/parameters/Query~1Label~0Filter",
    }
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/cyclic local \$ref/, stderr)
  end

  def test_parameter_unsupported_query_object_and_deep_object_fail_loudly
    spec = fixture("metadata-json.yaml")
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation["parameters"] << {
      "name" => "filter",
      "in" => "query",
      "style" => "deepObject",
      "schema" => { "type" => "object", "properties" => { "state" => { "type" => "string" } } },
    }
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/unsupported query parameter filter.*deepObject.*object/, stderr)
  end

  def test_parameter_and_schema_keywords_the_metadata_does_not_carry_stop_generation
    query = lambda do |extra, schema|
      spec = fixture("metadata-json.yaml")
      spec.dig("paths", "/fixture/widgets/{widgetId}", "post")["parameters"] << { "name" => "state", "in" => "query", "schema" => schema }.merge(extra)
      spec
    end
    text = { "type" => "string" }
    [
      [{ "deprecated" => true }, text, "deprecated"],
      [{ "allowEmptyValue" => true }, text, "allowEmptyValue"],
      [{ "allowReserved" => true }, text, "allowReserved"],
      [{ "content" => {} }, text, "content"],
      [{}, text.merge("const" => "OPEN"), "const"],
      [{}, text.merge("nullable" => true), "nullable"],
      [{}, text.merge("contentEncoding" => "base64"), "contentEncoding"],
      [{}, text.merge("oneOf" => []), "oneOf"],
      [{}, { "type" => "array", "items" => text.merge("not" => {}) }, "not"],
    ].each do |extra, schema, keyword|
      _stdout, stderr, status = run_generator_document(query.call(extra, schema))
      refute status.success?, keyword
      assert_match(/parameter state .*#{keyword}/, stderr)
    end
    # Words that only describe a parameter stay allowed, and nothing of them is needed in the metadata.
    described = query.call({ "description" => "d", "example" => "OPEN" }, text.merge("description" => "d", "title" => "t", "example" => "OPEN"))
    assert_equal({ "type" => "string" }, generate_document(described).fetch("operations").fetch(0).fetch("parameters").last.fetch("schema"))
  end

  def test_a_required_body_property_with_a_keyword_the_metadata_does_not_carry_stops_generation
    spec = fixture("metadata-json.yaml")
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation["requestBody"] = { "required" => true, "content" => { "application/json" => { "schema" => {
      "type" => "object", "required" => ["title"], "properties" => { "title" => { "type" => "string", "const" => "x" } }
    } } } }
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/request property title has unsupported keyword const/, stderr)
  end

  # The surfaces read a body by its properties, their types and the required list.
  # A shape that states one of those elsewhere would be dropped without a word.
  def test_a_request_body_shape_the_metadata_does_not_carry_stops_generation
    id = { "type" => "integer", "format" => "int64" }
    body = lambda do |property: nil, root: {}, name: "value", media: "application/json"|
      spec = fixture("metadata-json.yaml")
      spec["components"]["schemas"]["Node"] = { "type" => "object", "properties" => { "child" => { "$ref" => "#/components/schemas/Node" } } }
      spec["components"]["schemas"]["Ids"] = { "type" => "array", "items" => id, "uniqueItems" => true }
      spec["components"]["schemas"]["Id"] = id
      spec["components"]["schemas"]["Body"] = { "type" => "object", "properties" => { "parentId" => id, "child" => { "$ref" => "#/components/schemas/Body" } } }
      spec.dig("paths", "/fixture/widgets/{widgetId}", "post")["requestBody"] = { "content" => { media => { "schema" => {
        "type" => "object", "properties" => { name => property || {} }
      }.merge(root) } } }
      spec
    end
    composed = %w[allOf anyOf oneOf].to_h { |keyword| [keyword, [id]] }
    refused = composed.flat_map do |keyword, schemas|
      [
        [{ property: { keyword => schemas } }, /property value has unsupported keyword #{keyword}/],
        [{ property: { "type" => "array", "items" => { keyword => schemas } } }, /property value items has unsupported keyword #{keyword}/],
        [{ property: { "type" => "array", "items" => id, keyword => schemas } }, /property value has unsupported keyword #{keyword}/],
        [{ property: { "type" => "object", "properties" => { "inner" => { keyword => schemas } } } }, /property value property inner has unsupported keyword #{keyword}/],
        [{ root: { keyword => [] } }, /request has unsupported keyword #{keyword}/],
      ]
    end
    refused += %w[not maxProperties patternProperties propertyNames dependentRequired dependentSchemas if].map do |keyword|
      [{ root: { keyword => {} } }, /request has unsupported keyword #{keyword}/]
    end
    refused += [
      [{ root: { "additionalProperties" => false } }, /request has unsupported additionalProperties: false/],
      [{ property: { "type" => "object", "additionalProperties" => false } }, /property value has unsupported additionalProperties: false/],
      [{ property: true }, /property value must be a schema object/],
      [{ property: { "type" => "array", "items" => true } }, /property value items must be a schema object/],
      [{ property: { "type" => "array" } }, /property value items must be a schema object/],
      [{ property: { "type" => "null" } }, /property value has unsupported type "null"/],
      [{ property: { "const" => 1 } }, /property value has unsupported keyword const/],
      [{ name: "valueId", property: id.merge("minimum" => 1) }, /property valueId has unsupported keyword minimum/],
      [{ name: "valueId", property: { "$ref" => "#/components/schemas/Id", "minimum" => 1 } }, /keyword minimum beside \$ref/],
      [{ property: { "type" => "array", "items" => id.merge("maximum" => 1) } }, /property value items has unsupported keyword maximum/],
      [{ property: { "type" => "array", "items" => id, "uniqueItems" => true } }, /property value has unsupported keyword uniqueItems/],
      [{ property: { "type" => "array", "items" => id, "minItems" => 1 } }, /property value has unsupported keyword minItems/],
      [{ property: { "$ref" => "#/components/schemas/Ids" } }, /property value has unsupported keyword uniqueItems/],
      [{ property: { "type" => "array", "items" => { "$ref" => "#/components/schemas/Id" }, "uniqueItems" => true } }, /property value has unsupported keyword uniqueItems/],
      [{ property: { "type" => "array", "items" => { "type" => "string" }, "contains" => id } }, /property value has unsupported keyword contains/],
      [{ property: { "type" => "string", "contentEncoding" => "base64" } }, /property value has unsupported keyword contentEncoding/],
      [{ media: "multipart/form-data", property: { "type" => "string", "format" => "binary", "const" => "x" } }, /multipart\/form-data request property value has unsupported keyword const/],
    ]
    map = ->(schema) { { "type" => "object", "additionalProperties" => schema } }
    refused += composed.map { |keyword, schemas| [{ property: map.call({ keyword => schemas }) }, /value additionalProperties has unsupported keyword #{keyword}/] }
    refused += [
      [{ property: map.call({ "type" => %w[string null] }) }, /value additionalProperties has a list of types/],
      [{ property: map.call(map.call(false)) }, /value additionalProperties has unsupported additionalProperties: false/],
      [{ property: map.call({ "$ref" => "#/components/schemas/Id", "minimum" => 1 }) }, /keyword minimum beside \$ref/],
      [{ root: { "additionalProperties" => { "type" => "string", "const" => "x" } } }, /request additionalProperties has unsupported keyword const/],
    ]
    # An ID is checked as a property of the body named for one and as an element of an array property of the body.
    inside = ->(name, schema) { { "type" => "object", "properties" => { name => schema } } }
    ids = { "type" => "array", "items" => id }
    refused += [
      [{ property: id }, "property value"], [{ property: { "$ref" => "#/components/schemas/Id" } }, "property value"],
      [{ property: map.call(id) }, "value additionalProperties"], [{ root: { "additionalProperties" => id } }, "request additionalProperties"],
      [{ root: { "additionalProperties" => ids } }, "request additionalProperties items"],
      [{ property: inside.call("innerId", id) }, "property value property innerId"], [{ property: inside.call("inner", ids) }, "property inner items"],
      [{ property: { "type" => "array", "items" => inside.call("innerId", id) } }, "value items property innerId"],
      [{ property: { "type" => "array", "items" => ids } }, "property value items items"],
      [{ name: "valueId", property: { "$ref" => "#/components/schemas/Body" } }, "property valueId property parentId"],
      [{ name: "valueId", property: map.call(id) }, "property valueId additionalProperties"], [{ name: "paid", property: id }, "property paid"],
      [{ name: "valueIds", property: { "type" => "array", "items" => map.call(id) } }, "property valueIds items additionalProperties"],
    ].map { |shape, place| [shape, /#{place} is an ID in a place no surface checks/] }
    {
      "request property child property parentId" => { "$ref" => "#/components/schemas/Body" },
      "request items" => ids, "request" => id,
    }.each do |place, schema|
      spec = body.call
      spec.dig("paths", "/fixture/widgets/{widgetId}", "post", "requestBody", "content", "application/json")["schema"] = schema
      _stdout, stderr, status = run_generator_document(spec)
      refute status.success?, place
      assert_match(/#{place} is an ID in a place no surface checks/, stderr)
    end
    refused.each do |shape, message|
      _stdout, stderr, status = run_generator_document(body.call(**shape))
      refute status.success?, shape.inspect
      assert_match(message, stderr)
    end
    [
      {}, { "type" => "string", "maxLength" => 3, "title" => "t" }, { "type" => "array", "uniqueItems" => true, "items" => { "type" => "object", "required" => ["x"], "properties" => { "x" => { "type" => "string" } } } },
      { "type" => "object", "additionalProperties" => {} }, { "$ref" => "#/components/schemas/Node" }, ids, { "type" => "array", "items" => { "$ref" => "#/components/schemas/Id" } },
      map.call(map.call({ "type" => "string" })), map.call(true), [id, "valueId"], [ids, "valueId"],
    ].each do |shape|
      property, name = shape
      _stdout, stderr, status = run_generator_document(body.call(property: shape.is_a?(Array) ? property : shape, name: shape.is_a?(Array) ? name : "value"))
      assert status.success?, stderr
    end
  end

  # A reference is replaced by its target, and a list of types matches no rule: either would drop what it states.
  def test_a_keyword_beside_a_reference_or_a_list_of_types_stops_generation
    build = lambda do |property, item: nil, response: nil|
      spec = fixture("metadata-json.yaml")
      spec["components"]["schemas"].merge!("Id" => { "type" => "integer", "format" => "int64" }, "Ids" => { "type" => "array", "items" => { "$ref" => "#/components/schemas/Id" } })
      operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
      operation["requestBody"] = { "required" => true, "content" => { "application/json" => { "schema" => {
        "type" => "object", "required" => ["title"], "properties" => { "title" => { "type" => "string" }, "groupId" => property, "memberIds" => { "type" => "array", "items" => item || { "$ref" => "#/components/schemas/Id" } } }
      } } } }
      operation["responses"] = { "200" => { "description" => "ok", "content" => { "application/json" => { "schema" => {
        "type" => "object", "properties" => { "tags" => response || { "$ref" => "#/components/schemas/Ids" } }
      } } } } }
      spec
    end
    id = { "$ref" => "#/components/schemas/Id" }
    [
      [build.call(id.merge("minimum" => 1)), /keyword minimum beside \$ref #\/components\/schemas\/Id is not supported/],
      [build.call(id, item: id.merge("maximum" => 9)), /keyword maximum beside \$ref/],
      [build.call(id, response: { "$ref" => "#/components/schemas/Ids", "nullable" => true }), /keyword nullable beside \$ref/],
      [build.call({ "type" => %w[integer null], "format" => "int64" }), /request property groupId has a list of types/],
      [build.call(id, item: { "type" => %w[integer null], "format" => "int64" }), /request property memberIds items has a list of types/],
    ].each do |spec, message|
      _stdout, stderr, status = run_generator_document(spec)
      refute status.success?, message.inspect
      assert_match(message, stderr)
    end
    # A description beside a reference only describes, and what the target states reaches the metadata.
    described = generate_document(build.call(id.merge("description" => "The group."))).fetch("operations").fetch(0)
    assert_equal ["groupId"], described.dig("request", "targetIdProperties")
    assert_equal ["memberIds"], described.dig("request", "idArrayProperties")
    assert_equal ["tags"], described.dig("success", "optionalArrayProperties")
    nullable = generate_document(build.call(id, response: { "type" => %w[array null], "items" => {} })).fetch("operations").fetch(0)
    assert_nil nullable.dig("success", "optionalArrayProperties")
  end

  def test_request_with_a_second_unsupported_media_type_requires_explicit_selection
    spec = fixture("metadata-json.yaml")
    content = spec.dig("paths", "/fixture/widgets/{widgetId}", "post", "requestBody", "content")
    content["application/xml"] = { "schema" => { "type" => "object" } }
    _stdout, stderr, status = run_generator_document(spec)
    refute status.success?
    assert_match(/unsupported request media type application\/xml/, stderr)

    spec.dig("paths", "/fixture/widgets/{widgetId}", "post")["x-plaky115-request-media-type"] = "application/json"
    assert_equal "json", generate_document(spec).fetch("operations").fetch(0).dig("request", "kind")
  end

  def test_parameter_existing_expand_and_emails_serialization_stays_compatible
    metadata = generate(File.join(ROOT, "openapi/plaky115-dx.openapi.yaml"))
    operations = metadata.fetch("operations").to_h { |operation| [operation.fetch("operationId"), operation] }
    expand = operations.fetch("listItems").fetch("query").find { |parameter| parameter.fetch("name") == "expand" }
    emails = operations.fetch("listUsers").fetch("query").find { |parameter| parameter.fetch("name") == "emails" }
    assert_equal true, expand.fetch("array")
    assert_equal false, expand.fetch("explode")
    assert_equal true, emails.fetch("array")
    assert_equal true, emails.fetch("explode")
    refute_includes File.read(GENERATOR), "PAGINATION_QUERY_PARAMS"
  end

  private

  def fixture(name)
    YAML.safe_load(File.read(File.join(FIXTURES, name)), aliases: false)
  end

  def semantic_fixture
    spec = fixture("metadata-json.yaml")
    operation = spec.dig("paths", "/fixture/widgets/{widgetId}", "post")
    operation["description"] = "Create one fixture widget."
    operation["x-plaky115-confirmation"] = "none"
    operation["x-plaky115-compact-kind"] = "item"
    operation["x-plaky115-sensitive-output"] = false
    operation["x-plaky115-mcp"] = {
      "name" => "plaky_fixture_create_widget",
      "title" => "Create fixture widget",
      "scopes" => ["write"],
      "readOnlyHint" => false,
      "destructiveHint" => false,
      "idempotentHint" => false,
      "openWorldHint" => true,
    }
    spec
  end

  def method_fixture(method, mcp = {}, extensions = {})
    spec = semantic_fixture
    path_item = spec.dig("paths", "/fixture/widgets/{widgetId}")
    operation = path_item.delete("post")
    operation.fetch("x-plaky115-mcp").merge!(mcp)
    path_item[method] = operation.merge(extensions)
    spec
  end

  def generate(source)
    Dir.mktmpdir("plaky115-metadata-v2-") do |dir|
      out = File.join(dir, "metadata.json")
      _stdout, stderr, status = Open3.capture3("ruby", GENERATOR, "--source", source, "--out", out)
      assert status.success?, stderr
      return JSON.parse(File.read(out))
    end
  end

  def run_generator(source)
    Dir.mktmpdir("plaky115-metadata-v2-") do |dir|
      out = File.join(dir, "metadata.json")
      return Open3.capture3("ruby", GENERATOR, "--source", source, "--out", out)
    end
  end

  def generate_document(document)
    stdout, stderr, status, out = run_generator_document(document, include_out: true)
    assert status.success?, "#{stdout}\n#{stderr}"
    JSON.parse(File.read(out))
  ensure
    FileUtils.remove_entry(File.dirname(out)) if out && File.exist?(File.dirname(out))
  end

  def run_generator_document(document, include_out: false)
    dir = Dir.mktmpdir("plaky115-metadata-v2-")
    source = File.join(dir, "source.yaml")
    out = File.join(dir, "metadata.json")
    File.write(source, YAML.dump(document))
    stdout, stderr, status = Open3.capture3("ruby", GENERATOR, "--source", source, "--out", out)
    return [stdout, stderr, status, out] if include_out

    FileUtils.remove_entry(dir)
    [stdout, stderr, status]
  end
end
