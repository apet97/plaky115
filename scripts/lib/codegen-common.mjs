export function slug(operationId) {
  return operationId.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function pathParams(path) {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}

// Every key an operation's `request` object may carry in the operation
// metadata, and what each generator does with it:
//
//   "enforces"  the generated code applies it, or generation fails on a value
//               the generator cannot apply;
//   "ignores"   nothing is generated from it, for the reason in `why`. An
//               optional `holds` states what the generated code assumes
//               instead, and generation fails when the metadata says otherwise.
//
// A generator stops on a key that is not classified for it, so a descriptor
// added for one surface cannot reach the other unenforced: classify it for
// both here, in the change that teaches the second generator about it.
const mediaTypeByKind = { json: "application/json", multipart: "multipart/form-data" };
export const requestDescriptorKeys = Object.freeze({
  kind: { cli: "enforces", mcp: "enforces" },
  required: { cli: "enforces", mcp: "enforces" },
  requiredProperties: { cli: "enforces", mcp: "enforces" },
  requiredScalarSchemas: { cli: "enforces", mcp: "enforces" },
  targetIdProperties: { cli: "enforces", mcp: "enforces" },
  idArrayProperties: { cli: "enforces", mcp: "enforces" },
  fileNameProperties: { cli: "enforces", mcp: "enforces" },
  // describeOperation accepts one required binary part named file, which is what both generate.
  parts: { cli: "enforces", mcp: "enforces" },
  mediaType: {
    cli: "ignores", mcp: "ignores",
    why: "each client sets the content type from kind",
    holds: (request) => request.mediaType === mediaTypeByKind[request.kind],
  },
  rootKind: {
    cli: "ignores", mcp: "ignores",
    why: "a JSON request body is generated as an object",
    holds: (request) => request.rootKind === "object",
  },
  allowEmptyObject: {
    cli: "ignores", mcp: "ignores",
    why: "an empty object is refused exactly when a property is required",
    holds: (request) => request.allowEmptyObject === ((request.requiredProperties ?? []).length === 0),
  },
  schemaRef: {
    cli: "ignores", mcp: "ignores",
    why: "it points into the OpenAPI document; its constraints arrive through the other keys",
  },
  filenamePolicy: {
    cli: "ignores", mcp: "ignores",
    why: "the byte limit is hand-written in the Go client and in the SDK upload rule, and each is tested against this value",
  },
});

// Called by each generator for every operation before it emits anything.
export function assertRequestDescriptorKeys(operation, generator, keys = requestDescriptorKeys) {
  if (generator !== "cli" && generator !== "mcp") throw new Error(`unknown generator ${generator}`);
  const request = operation.request ?? {};
  for (const key of Object.keys(request)) {
    const handling = keys[key];
    if (handling?.[generator] !== "enforces" && handling?.[generator] !== "ignores") {
      throw new Error(`${operation.operationId}: the ${generator} generator does not classify request.${key}; `
        + "add it to requestDescriptorKeys in scripts/lib/codegen-common.mjs as enforced or ignored by each generator");
    }
    if (handling.holds && !handling.holds(request)) {
      throw new Error(`${operation.operationId}: request.${key} states what neither generator produces: ${handling.why}`);
    }
  }
}

export function describeOperation(operation) {
  if (!operation?.operationId || !operation?.method || !operation?.path) throw new Error("operation metadata is incomplete");
  const parameters = operation.parameters ?? [];
  for (const parameter of [...parameters, ...(operation.pagination?.inputs ?? [])]) assertSerialization(operation.operationId, parameter);
  const pathParameters = parameters.filter((parameter) => parameter.in === "path");
  const queryParameters = mergeParameters([
    ...parameters.filter((parameter) => parameter.in === "query"),
    ...(operation.pagination?.inputs ?? []),
  ], operation.operationId);
  const placeholders = pathParams(operation.path);
  const pathParameterNames = pathParameters.map((parameter) => parameter.name);
  if (new Set(placeholders).size !== placeholders.length
    || placeholders.length !== pathParameterNames.length
    || placeholders.some((name) => !pathParameterNames.includes(name))) {
    throw new Error(`${operation.operationId}: path placeholders and parameters disagree`);
  }
  if (operation.request?.kind === "multipart") validateMultipart(operation);
  return Object.freeze({
    pathParameters: Object.freeze([...pathParameters]),
    queryParameters: Object.freeze(queryParameters),
    pagination: operation.pagination ?? null,
    requestKind: operation.request?.kind,
    requestRootKind: operation.request?.rootKind,
    requestRequiredProperties: Object.freeze([...(operation.request?.requiredProperties ?? [])]),
    bodyTargetIds: Object.freeze([...(operation.request?.targetIdProperties ?? [])]),
    allowEmptyObject: operation.request?.allowEmptyObject,
    mutation: operation.mutation === true,
    isVoid: operation.success?.kind === "void",
    isArray: operation.success?.kind === "json-array",
    isPaged: operation.success?.kind === "paged-object",
    expectedStatuses: Object.freeze([...(operation.success?.statuses ?? [operation.success?.status])]),
    optionalArrayProperties: Object.freeze([...(operation.success?.optionalArrayProperties ?? [])]),
    successRootKind: operation.success?.rootKind,
    successRequiredProperties: Object.freeze([...(operation.success?.requiredProperties ?? [])]),
    createdIdPointer: operation.success?.createdIdPointer,
    sensitiveLink: operation.success?.sensitiveLink === true,
    acceptsIdempotencyKey: operation.mutation === true && operation.request?.kind !== "none",
  });
}

// The one serialization each generator writes per location: a path parameter
// as a single segment (`simple`, where `explode` changes nothing for a
// primitive) and a query parameter in the `form` style, an array repeated
// (`explode` true, the default) or comma-joined (`explode` false). Any other
// location, style or `explode` value would be generated as one of those, so it
// stops both generators. An absent `style` or `explode` is the OpenAPI default.
const emittedStyle = { path: "simple", query: "form" };

function assertSerialization(operationId, parameter) {
  const style = emittedStyle[parameter.in];
  if (!style) {
    throw new Error(`${operationId}: parameter ${parameter.name} is in ${parameter.in}; the generators emit only path and query parameters`);
  }
  if (parameter.style !== undefined && parameter.style !== style) {
    throw new Error(`${operationId}: ${parameter.in} parameter ${parameter.name} has style ${parameter.style}; the generators emit only ${style}`);
  }
  if (parameter.explode !== undefined && typeof parameter.explode !== "boolean") {
    throw new Error(`${operationId}: ${parameter.in} parameter ${parameter.name} has an explode that is not a boolean`);
  }
}

function mergeParameters(parameters, operationId) {
  const merged = [];
  const seen = new Map();
  for (const parameter of parameters) {
    const identity = `${parameter.in}:${parameter.name}`;
    const prior = seen.get(identity);
    if (!prior) {
      seen.set(identity, parameter);
      merged.push(parameter);
      continue;
    }
    for (const key of ["in", "required", "style", "explode"]) {
      if (prior[key] !== parameter[key]) throw new Error(`${operationId}: contradictory parameter ${parameter.name}`);
    }
    if (JSON.stringify(prior.schema) !== JSON.stringify(parameter.schema)) {
      throw new Error(`${operationId}: contradictory parameter schema ${parameter.name}`);
    }
  }
  return Object.freeze(merged);
}

function validateMultipart(operation) {
  const parts = operation.request.parts;
  const valid = parts?.length === 1 && parts[0].name === "file" && parts[0].required === true
    && parts[0].type === "string" && parts[0].format === "binary";
  if (!valid) throw new Error(`${operation.operationId}: expected a single required binary multipart part named file`);
}
