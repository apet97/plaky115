import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const REQUEST_KINDS = Object.freeze(["none", "json", "multipart"]);
export const SUCCESS_KINDS = Object.freeze(["json-object", "json-array", "paged-object", "void"]);
export const COMPACT_KINDS = Object.freeze([
  "raw",
  "space",
  "board",
  "item",
  "comment",
  "itemGroup",
  "itemFile",
  "downloadLink",
]);
export const CONFIRMATION_VALUES = Object.freeze(["none", "destructive"]);

const REQUIRED_OPERATION_KEYS = [
  "operationId",
  "method",
  "path",
  "request",
  "success",
  "mcpName",
  "mcpTitle",
  "description",
  "scopes",
  "readOnly",
  "destructive",
  "destructiveHint",
  "idempotent",
  "openWorld",
  "confirmation",
  "compactKind",
  "sensitiveOutput",
  "list",
  "mutation",
];
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"];
const PARAMETER_LOCATIONS = ["path", "query"];
const PARAMETER_TYPES = ["string", "integer", "number", "boolean", "array"];
const PART_TYPES = ["string", "integer", "number", "boolean"];
const ROOT_KINDS = ["object", "array", "string", "integer", "number", "boolean"];

const SCOPES = ["read", "write", "destructive"];
const EXPECTED_OPERATIONS_PATH = "openapi/plaky115-expected-operations.json";

// The generators trust what this returns. The file must pass the per-operation rules and hold exactly the
// operations the source root expects, so a hand-edited or stale file cannot generate a surface that is
// missing an operation or its guard.
export function loadOperationMetadata(root, relativePath = "openapi/plaky115-operation-metadata.json") {
  const path = isAbsolute(relativePath) ? relativePath : join(root, relativePath);
  const metadata = validateOperationMetadata(JSON.parse(readFileSync(path, "utf8")));
  requireExpectedOperations(metadata.operations, JSON.parse(readFileSync(join(root, EXPECTED_OPERATIONS_PATH), "utf8")));
  return metadata;
}

function requireExpectedOperations(operations, expected) {
  if (!Array.isArray(expected?.operations)) throw new Error(`${EXPECTED_OPERATIONS_PATH}: operations must be an array`);
  const key = ({ method, path, operationId }) => `${String(method).toUpperCase()} ${path} ${operationId}`;
  const expectedKeys = expected.operations.map(key);
  const actualKeys = operations.map(key);
  const missing = expectedKeys.filter((entry) => !actualKeys.includes(entry));
  const unexpected = actualKeys.filter((entry) => !expectedKeys.includes(entry));
  if (missing.length === 0 && unexpected.length === 0 && actualKeys.length === expectedKeys.length) return;
  const detail = [...missing.map((entry) => `missing ${entry}`), ...unexpected.map((entry) => `unexpected ${entry}`)].join("; ");
  throw new Error(`metadata at operations: ${actualKeys.length} operations do not match the expected inventory of ${expectedKeys.length}; ${detail}`);
}

export function validateOperationMetadata(metadata) {
  requireObject(metadata, "metadata");
  if (metadata.descriptorVersion !== 2) {
    throw new Error(`metadata at descriptorVersion: unsupported value ${metadata.descriptorVersion}`);
  }
  if (!Array.isArray(metadata.operations)) throw new Error("metadata at operations: must be an array");

  const operationIds = new Set();
  const mcpNames = new Set();
  const operations = metadata.operations.map((rawOperation, index) => {
    requireObject(rawOperation, `operations[${index}]`);
    const provisionalId = typeof rawOperation.operationId === "string"
      ? rawOperation.operationId
      : `operations[${index}]`;
    for (const key of REQUIRED_OPERATION_KEYS) {
      if (!(key in rawOperation)) fail(provisionalId, key, "is required");
    }

    const operation = structuredClone(rawOperation);
    const id = operation.operationId;
    requireString(id, id, "operationId");
    requireOneOf(operation.method, HTTP_METHODS, id, "method");
    requireString(operation.path, id, "path");
    requireString(operation.mcpName, id, "mcpName");
    requireString(operation.mcpTitle, id, "mcpTitle");
    requireString(typeof operation.description === "string" ? operation.description.trim() : operation.description, id, "description");
    if (!Array.isArray(operation.scopes) || operation.scopes.some((scope) => typeof scope !== "string")) {
      fail(id, "scopes", "must be an array of strings");
    }
    for (const key of [
      "readOnly", "destructive", "destructiveHint", "idempotent", "openWorld", "sensitiveOutput",
      "list", "mutation",
    ]) {
      if (typeof operation[key] !== "boolean") fail(id, key, "must be a boolean");
    }
    requireOneOf(operation.confirmation, CONFIRMATION_VALUES, id, "confirmation");
    validateMethodSemantics(operation, id);
    requireOneOf(operation.compactKind, COMPACT_KINDS, id, "compactKind");
    validateRequest(operation.request, id);
    validateSuccess(operation.success, id);

    operation.parameters = normalizeArray(operation.parameters, id, "parameters");
    operation.parameters.forEach((parameter, parameterIndex) => {
      validateParameter(parameter, id, `parameters[${parameterIndex}]`);
    });
    operation.query = normalizeArray(operation.query, id, "query");
    operation.pagination = normalizePagination(operation.pagination, id, operation.parameters);

    if (operationIds.has(id)) throw new Error(`duplicate operationId: ${id}`);
    if (mcpNames.has(operation.mcpName)) throw new Error(`duplicate mcpName: ${operation.mcpName}`);
    operationIds.add(id);
    mcpNames.add(operation.mcpName);
    return operation;
  });

  return { ...structuredClone(metadata), operations };
}

// The rules scripts/generate-operation-metadata.rb applies when it writes the file, held again when the
// file is read: the scopes select the MCP mount and the confirmation selects the raw CLI's --confirm guard,
// so neither may disagree with the HTTP method.
function validateMethodSemantics(operation, id) {
  const { method, scopes, readOnly, destructiveHint } = operation;
  if (scopes.length === 0 || new Set(scopes).size !== scopes.length || scopes.some((scope) => !SCOPES.includes(scope))) {
    fail(id, "scopes", "must be a non-empty array of distinct known scopes");
  }
  if (readOnly !== (method === "GET")) fail(id, "readOnly", "must be true exactly for GET operations");
  if (operation.mutation === readOnly) fail(id, "mutation", "must be the opposite of readOnly");
  if (readOnly && (scopes.length !== 1 || scopes[0] !== "read")) fail(id, "scopes", "a read-only operation requires exactly the read scope");
  if (!readOnly && (!scopes.includes("write") || scopes.includes("read"))) {
    fail(id, "scopes", "a mutation requires the write scope without the read scope");
  }
  if (readOnly && destructiveHint) fail(id, "destructiveHint", "must be false for a read-only operation");
  const guarded = scopes.includes("destructive");
  if (method === "DELETE" && !guarded) fail(id, "scopes", "a DELETE operation requires the destructive scope");
  if (guarded && !destructiveHint) fail(id, "destructiveHint", "is required by the destructive scope");
  if (operation.destructive !== guarded) fail(id, "destructive", "must be true exactly when the destructive scope is present");
  if ((operation.confirmation === "destructive") !== guarded) {
    fail(id, "confirmation", "must be destructive exactly when the destructive scope is present");
  }
}

function validateRequest(request, id) {
  requireObject(request, `operation ${id} at request`);
  requireOneOf(request.kind, REQUEST_KINDS, id, "request.kind");
  if (typeof request.required !== "boolean") fail(id, "request.required", "must be a boolean");
  if (request.kind !== "none") {
    requireString(request.mediaType, id, "request.mediaType");
    requireOneOf(request.rootKind, ROOT_KINDS, id, "request.rootKind");
    if (!Array.isArray(request.requiredProperties) || request.requiredProperties.some((property) => typeof property !== "string")) {
      fail(id, "request.requiredProperties", "must be an array of strings");
    }
    if (request.requiredProperties.some((property, index, properties) => properties.indexOf(property) !== index)) {
      fail(id, "request.requiredProperties", "must not contain duplicates");
    }
    if (request.rootKind === "object") {
      if (typeof request.allowEmptyObject !== "boolean") fail(id, "request.allowEmptyObject", "must be a boolean");
      if (request.allowEmptyObject && request.requiredProperties.length > 0) {
        fail(id, "request.allowEmptyObject", "cannot be true when requiredProperties is non-empty");
      }
    } else if (request.allowEmptyObject !== undefined) {
      fail(id, "request.allowEmptyObject", "is only valid for object roots");
    }
  }
  if (request.requiredScalarSchemas !== undefined) {
    requireObject(request.requiredScalarSchemas, `operation ${id} at request.requiredScalarSchemas`);
    for (const [name, schema] of Object.entries(request.requiredScalarSchemas)) {
      const path = `request.requiredScalarSchemas.${name}`;
      if (request.kind !== "json" || !request.requiredProperties.includes(name)) fail(id, path, "must describe a required JSON property");
      validateParameterSchema(schema, id, path);
      requireOneOf(schema.type, PART_TYPES, id, `${path}.type`);
    }
  }
  if (request.targetIdProperties !== undefined) {
    const targets = request.targetIdProperties;
    if (request.kind !== "json" || request.rootKind !== "object" || !Array.isArray(targets)
      || targets.some((name) => typeof name !== "string" || !name.endsWith("Id"))
      || new Set(targets).size !== targets.length) {
      fail(id, "request.targetIdProperties", "must name distinct ID properties of a JSON object");
    }
  }
  if (request.idArrayProperties !== undefined) {
    const arrays = request.idArrayProperties;
    const claimed = [...(request.targetIdProperties ?? []), ...Object.keys(request.requiredScalarSchemas ?? {})];
    if (request.kind !== "json" || request.rootKind !== "object" || !Array.isArray(arrays) || arrays.length === 0
      || arrays.some((name) => typeof name !== "string" || name === "" || claimed.includes(name))
      || new Set(arrays).size !== arrays.length) {
      fail(id, "request.idArrayProperties", "must name distinct array properties of a JSON object");
    }
  }
  if (request.fileNameProperties !== undefined) {
    const names = request.fileNameProperties;
    if (request.kind !== "json" || request.rootKind !== "object" || !Array.isArray(names) || names.length === 0
      || names.some((name) => request.requiredScalarSchemas?.[name]?.type !== "string")
      || new Set(names).size !== names.length) {
      fail(id, "request.fileNameProperties", "must name distinct required string properties of a JSON object");
    }
  }
  if (request.schemaRef !== undefined) requireString(request.schemaRef, id, "request.schemaRef");
  if (request.filenamePolicy !== undefined) validateFilenamePolicy(request.filenamePolicy, id, "request.filenamePolicy");
  if (request.kind === "multipart") {
    request.parts = normalizeArray(request.parts, id, "request.parts");
    request.parts.forEach((part, index) => {
      const path = `request.parts[${index}]`;
      requireObject(part, `operation ${id} at ${path}`);
      requireString(part.name, id, `${path}.name`);
      if (typeof part.required !== "boolean") fail(id, `${path}.required`, "must be a boolean");
      requireOneOf(part.type, PART_TYPES, id, `${path}.type`);
      if (part.format !== undefined) requireString(part.format, id, `${path}.format`);
    });
  }
}

function validateSuccess(success, id) {
  requireObject(success, `operation ${id} at success`);
  if (!Number.isInteger(success.status) || success.status < 200 || success.status > 299) {
    fail(id, "success.status", "must be a successful HTTP status");
  }
  if (success.statuses !== undefined) {
    const statuses = success.statuses;
    if (!Array.isArray(statuses) || !statuses.includes(success.status) || new Set(statuses).size !== statuses.length ||
      statuses.some(status => !Number.isInteger(status) || status < 200 || status > 299)) {
      fail(id, "success.statuses", "must contain distinct successful HTTP statuses including the selected status");
    }
  }
  if (success.optionalArrayProperties !== undefined) {
    const names = success.optionalArrayProperties;
    if (success.rootKind !== "object" || !Array.isArray(names) || names.some(name => typeof name !== "string" || success.requiredProperties?.includes(name))) {
      fail(id, "success.optionalArrayProperties", "must list optional object property names");
    }
  }
  requireOneOf(success.kind, SUCCESS_KINDS, id, "success.kind");
  if (success.kind !== "void") {
    requireString(success.mediaType, id, "success.mediaType");
    requireOneOf(success.rootKind, ROOT_KINDS, id, "success.rootKind");
    if (success.kind === "json-array" && success.rootKind !== "array") fail(id, "success.rootKind", "must be array for json-array");
    if (["json-object", "paged-object"].includes(success.kind) && success.rootKind !== "object") {
      fail(id, "success.rootKind", `must be object for ${success.kind}`);
    }
    if (success.rootKind === "object") {
      if (!Array.isArray(success.requiredProperties) || success.requiredProperties.some((property) => typeof property !== "string")) {
        fail(id, "success.requiredProperties", "must be an array of strings");
      }
      if (success.requiredProperties.some((property, index, properties) => properties.indexOf(property) !== index)) {
        fail(id, "success.requiredProperties", "must not contain duplicates");
      }
    }
    if (success.kind === "paged-object") {
      if (!success.requiredProperties.includes("data") || !success.requiredProperties.includes("hasMore")) {
        fail(id, "success.requiredProperties", "paged-object requires data and hasMore");
      }
    }
    if (success.createdIdPointer !== undefined) requireString(success.createdIdPointer, id, "success.createdIdPointer");
    if (success.sensitiveLink !== undefined && typeof success.sensitiveLink !== "boolean") {
      fail(id, "success.sensitiveLink", "must be a boolean");
    }
  }
}

function validateParameter(parameter, id, path) {
  requireObject(parameter, `operation ${id} at ${path}`);
  requireString(parameter.name, id, `${path}.name`);
  requireOneOf(parameter.in, PARAMETER_LOCATIONS, id, `${path}.in`);
  if (typeof parameter.required !== "boolean") fail(id, `${path}.required`, "must be a boolean");
  if (parameter.in === "path" && parameter.required !== true) fail(id, `${path}.required`, "path parameters must be required");
  if (parameter.style !== undefined) requireString(parameter.style, id, `${path}.style`);
  if (parameter.explode !== undefined && typeof parameter.explode !== "boolean") fail(id, `${path}.explode`, "must be a boolean");
  validateParameterSchema(parameter.schema, id, `${path}.schema`);
}

function validateParameterSchema(schema, id, path) {
  requireObject(schema, `operation ${id} at ${path}`);
  if (!PARAMETER_TYPES.includes(schema.type)) fail(id, `${path}.type`, `unsupported value ${schema.type}`);
  if (schema.type === "array") {
    requireObject(schema.items, `operation ${id} at ${path}.items`);
    if (!PART_TYPES.includes(schema.items.type)) {
      fail(id, `${path}.items.type`, `unsupported value ${schema.items.type}`);
    }
    validateParameterSchema(schema.items, id, `${path}.items`);
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    fail(id, `${path}.enum`, "must be a non-empty array");
  }
  if (schema.format !== undefined) requireString(schema.format, id, `${path}.format`);
  if (schema.pattern !== undefined) requireString(schema.pattern, id, `${path}.pattern`);
  for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]) {
    if (schema[key] !== undefined && (typeof schema[key] !== "number" || !Number.isFinite(schema[key]))) {
      fail(id, `${path}.${key}`, "must be a finite number");
    }
  }
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"]) {
    if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || schema[key] < 0)) {
      fail(id, `${path}.${key}`, "must be a non-negative integer");
    }
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") {
    fail(id, `${path}.uniqueItems`, "must be a boolean");
  }
  if (schema.multipleOf !== undefined && schema.multipleOf <= 0) {
    fail(id, `${path}.multipleOf`, "must be greater than zero");
  }
  if (schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum) {
    fail(id, `${path}`, "minimum cannot exceed maximum");
  }
  if (schema.minLength !== undefined && schema.maxLength !== undefined && schema.minLength > schema.maxLength) {
    fail(id, `${path}`, "minLength cannot exceed maxLength");
  }
  if (schema.minItems !== undefined && schema.maxItems !== undefined && schema.minItems > schema.maxItems) {
    fail(id, `${path}`, "minItems cannot exceed maxItems");
  }
}

function normalizePagination(pagination, id, parameters) {
  if (pagination == null) return null;
  requireObject(pagination, `operation ${id} at pagination`);
  const normalized = structuredClone(pagination);
  requireOneOf(normalized.kind, ["pageNumber"], id, "pagination.kind");
  for (const key of ["pageParameter", "sizeParameter", "resultsPointer", "hasMorePointer"]) {
    requireString(normalized[key], id, `pagination.${key}`);
  }
  if (normalized.pageParameter === normalized.sizeParameter) fail(id, "pagination", "page and size parameters must differ");
  normalized.inputs = normalizeArray(normalized.inputs, id, "pagination.inputs");
  if (normalized.inputs.length !== 2) fail(id, "pagination.inputs", "must contain page and size parameters");
  normalized.inputs.forEach((parameter, index) => {
    validateParameter(parameter, id, `pagination.inputs[${index}]`);
    if (parameter.in !== "query") fail(id, `pagination.inputs[${index}].in`, "pagination inputs must be query parameters");
  });
  const inputNames = normalized.inputs.map((parameter) => parameter.name);
  if (inputNames[0] !== normalized.pageParameter || inputNames[1] !== normalized.sizeParameter) {
    fail(id, "pagination.inputs", "must match pageParameter and sizeParameter in order");
  }
  if (new Set(inputNames).size !== inputNames.length) fail(id, "pagination.inputs", "must contain unique parameter names");
  for (const inputName of inputNames) {
    if (parameters.some((parameter) => parameter.in === "query" && parameter.name === inputName)) {
      fail(id, "pagination.inputs", `duplicates generic query parameter ${inputName}`);
    }
  }
  return normalized;
}

function validateFilenamePolicy(policy, id, path) {
  requireObject(policy, `operation ${id} at ${path}`);
  if (!Number.isInteger(policy.maxUtf8Bytes) || policy.maxUtf8Bytes < 1) {
    fail(id, `${path}.maxUtf8Bytes`, "must be a positive integer");
  }
  requireString(policy.evidence, id, `${path}.evidence`);
}

function normalizeArray(value, id, path) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail(id, path, "must be an array");
  return structuredClone(value);
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: must be an object`);
  }
}

function requireString(value, id, path) {
  if (typeof value !== "string" || value.length === 0) fail(id, path, "must be a non-empty string");
}

function requireOneOf(value, allowed, id, path) {
  if (!allowed.includes(value)) fail(id, path, `unsupported value ${value}`);
}

function fail(id, path, message) {
  throw new Error(`operation ${id} at ${path}: ${message}`);
}
