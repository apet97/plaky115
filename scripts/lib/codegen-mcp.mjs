import { assertRequestDescriptorKeys, describeOperation, slug } from "./codegen-common.mjs";

// What a compacted result leaves out, named so a model knows when to ask for the payload.
const RAW_PAYLOAD_DETAIL = {
  item: "field values",
  board: "field definitions and groups",
  comment: "reactions and replies",
};

export function buildRawToolModule(op) {
  assertRequestDescriptorKeys(op, "mcp");
  const descriptor = describeOperation(op);
  const { pathParameters, queryParameters } = descriptor;
  const hasJsonBody = descriptor.requestKind === "json";
  const hasMultipartBody = descriptor.requestKind === "multipart";
  const hasQuery = queryParameters.length > 0;
  const isVoid = descriptor.isVoid;
  const isArray = descriptor.isArray;
  const isMutation = descriptor.mutation;
  const camelOp = op.operationId;
  // A missing hint must not fall back to false, which MCP defines as "only additive updates".
  if (typeof op.destructiveHint !== "boolean") throw new Error(`${camelOp}: destructiveHint must be a boolean`);
  if (typeof op.description !== "string" || op.description.trim() === "") throw new Error(`${camelOp}: description must be a non-empty string`);
  const targetParameters = pathParameters.filter((parameter) => parameter.name.endsWith("Id"));
  const createdIdKey = descriptor.createdIdPointer !== undefined ? createdIdKeyFor(camelOp) : undefined;
  const { bodyTargetIds } = descriptor;
  // includeRaw exists only where the result is compacted. A void receipt and a raw-kind result have
  // nothing more to return, and the signed download link must never be copied into a second field.
  const acceptsRaw = !isVoid && op.sensitiveOutput !== true && !descriptor.sensitiveLink && op.compactKind !== "raw";
  if (acceptsRaw && [...pathParameters, ...queryParameters].some((parameter) => parameter.name === "includeRaw")) {
    throw new Error(`${camelOp}: an API parameter named includeRaw collides with the raw payload flag`);
  }
  const needsInt64Id = descriptor.sensitiveLink || Object.values(op.request?.requiredScalarSchemas ?? {}).some(usesInt64) || bodyTargetIds.length > 0 || [...pathParameters, ...queryParameters].some((parameter) => usesInt64(parameter.schema));
  const lines = [];
  lines.push(`// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=${camelOp}`);
  lines.push(`import { z } from "zod";`);
  lines.push(`import { request } from "plaky115/runtime/http.js";`);
  const needsBoundedArray = [...Object.values(op.request?.requiredScalarSchemas ?? {}), ...[...pathParameters, ...queryParameters].map((parameter) => parameter.schema)].some((schema) => schema.type === "array");
  const idImports = [needsInt64Id && "int64Id", op.request?.idArrayProperties?.length > 0 && "int64IdArrays"].filter(Boolean);
  if (needsBoundedArray) lines.push(`import { boundedArray } from "../../runtime/bounded-array.js";`);
  if (hasJsonBody) lines.push(`import { exactJson } from "../../runtime/exact-json.js";`);
  if (idImports.length > 0) lines.push(`import { ${idImports.join(", ")} } from "../../runtime/ids.js";`);
  if (hasMultipartBody) lines.push(`import { buildFileUploadFormData } from "../../runtime/upload.js";`);
  if (op.request?.fileNameProperties?.length > 0) lines.push(`import { uploadFileName } from "../../runtime/upload.js";`);
  lines.push(`import type { McpToolDefinition } from "../../runtime/types.js";`);
  lines.push(``);
  lines.push(`const args = z.strictObject({`);
  for (const parameter of [...pathParameters, ...queryParameters]) {
    lines.push(`  ${propertyKey(parameter.name)}: ${zodParameter(parameter)},`);
  }
  if (hasJsonBody) {
    // exactJson sees the caller's own body before the schema copies it: a copy has already lost an own
    // __proto__ key, and the tool must send the body it was given or refuse it.
    const bodySchema = `exactJson(${zodRequestBody(op)})`;
    const optional = op.request.required ? "" : ".optional()";
    lines.push(`  body: ${bodySchema}.describe(${JSON.stringify(`JSON request body for ${op.summary ?? op.operationId}.`)})${optional},`);
  }
  if (hasMultipartBody) {
    lines.push(`  fileBase64: z.string().describe("Canonical base64 file content; decoded size is bounded before upload."),`);
    lines.push(`  fileName: z.string().min(1).describe("File name sent in the multipart upload."),`);
    lines.push(`  contentType: z.string().describe("Optional file media type, such as application/pdf.").optional(),`);
  }
  if (acceptsRaw) {
    lines.push(`  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),`);
  }
  lines.push(`});`);
  const receipts = "receipts: z.array(z.unknown())";
  if (isVoid) {
    lines.push(`const output = z.object({ ok: z.boolean()${isMutation ? `, ${receipts}` : ""} });`);
  } else {
    lines.push(`const rawOutput = ${isArray ? "z.array(z.unknown())" : responseObjectSchema(descriptor)};`);
    // The array wrapper is a closed object, so the raw keys must be declared. Object results are loose.
    const rawKeys = acceptsRaw ? ", raw: rawOutput.optional(), rawOmitted: z.literal(true).optional()" : "";
    const output = isArray ? `z.object({ data: rawOutput, hasMore: z.literal(false)${rawKeys} })` : "rawOutput";
    lines.push(`const output = ${output}${isMutation ? `.extend({ ${receipts} })` : ""};`);
  }
  lines.push(``);
  lines.push(`export const ${camelOp}Tool: McpToolDefinition = {`);
  lines.push(`  name: "${op.mcpName}",`);
  lines.push(`  title: ${JSON.stringify(op.mcpTitle ?? op.summary ?? op.operationId)},`);
  lines.push(`  description: ${JSON.stringify(`${op.description}${rawGuidance(op, descriptor, acceptsRaw)}`)},`);
  lines.push(`  scopes: ${JSON.stringify(op.scopes ?? [])},`);
  lines.push(`  sensitiveOutput: ${op.sensitiveOutput === true},`);
  lines.push(`  annotations: {`);
  lines.push(`    readOnlyHint: ${op.readOnly === true},`);
  lines.push(`    destructiveHint: ${op.destructiveHint},`);
  lines.push(`    idempotentHint: ${op.idempotent === true},`);
  lines.push(`    openWorldHint: ${op.openWorld === true},`);
  lines.push(`  },`);
  lines.push(`  inputSchema: args,`);
  lines.push(`  outputSchema: output,`);
  const usesInput = pathParameters.length > 0 || hasQuery || hasJsonBody || hasMultipartBody || acceptsRaw;
  lines.push(`  async handler(${usesInput ? "input" : "_input"}, ctx) {`);
  if (usesInput) lines.push(`    const parsed = args.parse(input);`);
  if (hasQuery) {
    lines.push(`    const query = {`);
    for (const parameter of queryParameters) {
      const access = propertyAccess("parsed", parameter.name);
      lines.push(`      ...(${access} !== undefined ? { ${propertyKey(parameter.name)}: ${access} } : {}),`);
    }
    lines.push(`    };`);
  }
  if (hasMultipartBody) {
    lines.push(`    const body = buildFileUploadFormData({`);
    lines.push(`      fileBase64: parsed.fileBase64,`);
    lines.push(`      fileName: parsed.fileName,`);
    lines.push(`      ...(parsed.contentType !== undefined ? { contentType: parsed.contentType } : {}),`);
    lines.push(`    });`);
  }
  const requestType = isArray ? "<unknown[]>" : isVoid ? "<void>" : "<Record<string, unknown>>";
  const arrayFormats = Object.fromEntries(queryParameters.filter(p => p.schema.type === "array")
    .map(p => [p.name, p.explode === false ? "comma" : "repeat"]));
  const requestFields = (indent) => {
    lines.push(`${indent}expectedStatuses: ${JSON.stringify(descriptor.expectedStatuses)},`);
    if (createdIdKey !== undefined) lines.push(`${indent}requireCreatedId: true,`);
    if (op.sensitiveOutput === true) lines.push(`${indent}sensitiveOutput: true,`);
    if (hasQuery) lines.push(`${indent}query,`);
    if (Object.keys(arrayFormats).length) lines.push(`${indent}queryArrayFormat: ${JSON.stringify(arrayFormats)},`);
  };
  if (isMutation) {
    lines.push(isVoid ? `    await ctx.attempt.mutate({` : `    const result = await ctx.attempt.mutate({`);
    lines.push(`      operation: "${camelOp}",`);
    const targetEntries = targetParameters.map((parameter) => `${propertyKey(parameter.name)}: String(${propertyAccess("parsed", parameter.name)})`);
    for (const name of bodyTargetIds) {
      const key = JSON.stringify(name);
      const value = `parsed.body?.[${key}]`;
      const entry = `${propertyKey(name)}: int64Id.parse(${value})`;
      targetEntries.push(op.request.required && descriptor.requestRequiredProperties.includes(name)
        ? entry : `...(${value} != null ? { ${entry} } : {})`);
    }
    lines.push(`      targetIds: ${targetEntries.length === 0 ? "{}" : `{ ${targetEntries.join(", ")} }`},`);
    if (createdIdKey !== undefined) lines.push(`      createdIdKey: "${createdIdKey}",`);
    lines.push(`      run: async () => {`);
    lines.push(isVoid ? `        await request${requestType}({` : `        const result = await request${requestType}({`);
    lines.push(`          method: "${op.method}",`);
    lines.push(`          path: ${formatTsPath(op.path, pathParameters)},`);
    requestFields("          ");
    if (hasJsonBody) lines.push(`          body: parsed.body,`);
    if (hasMultipartBody) lines.push(`          body,`);
    if (isVoid) lines.push(`          responseType: "void",`);
    lines.push(`          operationId: "${camelOp}",`);
    lines.push(`        }, ctx.requestOptions);`);
    if (!isVoid) lines.push(`        rawOutput.parse(result);`);
    if (!isVoid) lines.push(`        return result;`);
    lines.push(`      },`);
    lines.push(`    });`);
  } else {
    lines.push(isVoid ? `    await request${requestType}({` : `    const result = await request${requestType}({`);
    lines.push(`      method: "${op.method}",`);
    lines.push(`      path: ${formatTsPath(op.path, pathParameters)},`);
    requestFields("      ");
    if (hasJsonBody) lines.push(`      body: parsed.body,`);
    if (hasMultipartBody) lines.push(`      body,`);
    if (isVoid) lines.push(`      responseType: "void",`);
    lines.push(`      operationId: "${camelOp}",`);
    lines.push(`    }, ctx.requestOptions);`);
    if (!isVoid) lines.push(`    rawOutput.parse(result);`);
  }
  if (isVoid) {
    lines.push(`    return ctx.respond({ ok: true }, { compactKind: ${JSON.stringify(op.compactKind)}${isMutation ? ", includeReceipts: true" : ""} });`);
  } else {
    const includeRaw = acceptsRaw ? ", includeRaw: parsed.includeRaw === true" : "";
    lines.push(`    return ctx.respond(result, { compactKind: ${JSON.stringify(op.compactKind)}${isMutation ? ", includeReceipts: true" : ""}${includeRaw} });`);
  }
  lines.push(`  },`);
  lines.push(`};`);
  lines.push(``);
  return lines.join("\n");
}

// MCP-only suffix: the shared operation description also feeds surfaces that have no includeRaw.
function rawGuidance(op, descriptor, acceptsRaw) {
  if (!acceptsRaw) return "";
  const detail = RAW_PAYLOAD_DETAIL[op.compactKind];
  const retry = descriptor.isPaged ? " If rawOmitted is true, retry with a smaller pageSize." : "";
  return ` Compact by default; includeRaw: true adds the full API payload${detail ? `, including ${detail}` : ""}.${retry}`;
}

function formatTsPath(path, parameters) {
  if (parameters.length === 0) return JSON.stringify(path);
  const parameterNames = new Set(parameters.map(({ name }) => name));
  const escaped = path
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\{([^}]+)\}/g, (_, key) => {
      if (!parameterNames.has(key)) throw new Error(`path placeholder ${key} has no path parameter metadata`);
      return `\${encodeURIComponent(String(${propertyAccess("parsed", key)}))}`;
    });
  return `\`${escaped}\``;
}

function zodParameter(parameter) {
  let schema = zodSchema(parameter.schema);
  if (parameter.in === "path" && parameter.schema.type === "string") schema += '.refine(value => value !== "" && value !== "." && value !== "..", "invalid path segment")';
  const description = parameter.description ?? `${parameter.name} ${parameter.in} parameter for this Plaky operation.`;
  schema += `.describe(${JSON.stringify(description)})`;
  if (!parameter.required) schema += ".optional()";
  return schema;
}

function zodSchema(schema) {
  let result;
  if (Array.isArray(schema.enum)) {
    result = schema.enum.every((value) => typeof value === "string")
      ? `z.enum(${JSON.stringify(schema.enum)})`
      : `z.union([${schema.enum.map((value) => `z.literal(${JSON.stringify(value)})`).join(", ")}])`;
  } else {
    switch (schema.type) {
      case "string": result = "z.string()"; break;
      case "integer": result = schema.format === "int64" ? "int64Id" : "z.number().int()"; break;
      case "number": result = "z.number()"; break;
      case "boolean": result = "z.boolean()"; break;
      case "array": result = `z.array(${zodSchema(schema.items)})`; break;
      default: throw new Error(`unsupported parameter schema type: ${schema.type}`);
    }
  }
  result = applyZodConstraints(result, schema);
  return schema.type === "array" ? `boundedArray(${result})` : result;
}

function applyZodConstraints(expression, schema) {
  if (schema.type === "string") {
    if (schema.minLength !== undefined) expression += `.min(${numberLiteral(schema.minLength)})`;
    if (schema.maxLength !== undefined) expression += `.max(${numberLiteral(schema.maxLength)})`;
    if (schema.pattern !== undefined) expression += `.regex(new RegExp(${JSON.stringify(schema.pattern)}))`;
  } else if ((schema.type === "integer" || schema.type === "number") && schema.format !== "int64") {
    if (schema.minimum !== undefined) expression += `.min(${numberLiteral(schema.minimum)})`;
    if (schema.maximum !== undefined) expression += `.max(${numberLiteral(schema.maximum)})`;
    if (schema.exclusiveMinimum !== undefined) {
      const value = schema.exclusiveMinimum === true ? schema.minimum : schema.exclusiveMinimum;
      if (value !== undefined) expression += `.gt(${numberLiteral(value)})`;
    }
    if (schema.exclusiveMaximum !== undefined) {
      const value = schema.exclusiveMaximum === true ? schema.maximum : schema.exclusiveMaximum;
      if (value !== undefined) expression += `.lt(${numberLiteral(value)})`;
    }
    if (schema.multipleOf !== undefined) expression += `.multipleOf(${numberLiteral(schema.multipleOf)})`;
  } else if (schema.type === "array") {
    if (schema.minItems !== undefined) expression += `.min(${numberLiteral(schema.minItems)})`;
    if (schema.maxItems !== undefined) expression += `.max(${numberLiteral(schema.maxItems)})`;
    if (schema.uniqueItems === true) expression += `.refine((value) => new Set(value).size === value.length, "must contain unique items")`;
  }
  return expression;
}

function zodRequestBody(operation) {
  // A refinement checks the ID arrays in place: declared as object fields, they would move ahead of the caller's other keys.
  const idArrays = operation.request?.idArrayProperties ?? [];
  const checked = idArrays.length === 0 ? "" : `.superRefine(int64IdArrays([${idArrays.map(name => JSON.stringify(name)).join(", ")}]))`;
  return `${zodRequestObject(operation)}${checked}`;
}

function zodRequestObject(operation) {
  const required = operation.request?.requiredProperties ?? [];
  const fileNames = operation.request?.fileNameProperties ?? [];
  for (const name of fileNames) {
    if (!required.includes(name) || operation.request.requiredScalarSchemas?.[name]?.type !== "string") {
      throw new Error(`${operation.operationId}: file-name property ${name} must be a required string`);
    }
  }
  if (!required.length) return "z.record(z.string(), z.unknown())";
  const fields = required.map(name => {
    const property = operation.request.requiredScalarSchemas?.[name];
    let schema = property ? zodSchema(property) : "z.unknown().nonoptional()";
    // A stored file name is what a client later saves a download under: it follows the upload rule.
    if (fileNames.includes(name)) schema += ".superRefine(uploadFileName)";
    if (operation.request.targetIdProperties?.includes(name)) {
      schema = "z.union([z.string(), z.number()]).refine(value => int64Id.safeParse(value).success)";
    }
    return `${propertyKey(name)}: ${schema}`;
  });
  return `z.looseObject({ ${fields.join(", ")} })`;
}

function responseObjectSchema(descriptor) {
  const required = new Set(descriptor.successRequiredProperties ?? []);
  if (descriptor.createdIdPointer === "$.id") required.add("id");
  if (descriptor.sensitiveLink) required.add("url");
  const fields = [...required].map((property) => {
    if (property === "data" && descriptor.isPaged) return "data: z.array(z.unknown())";
    if (property === "hasMore" && descriptor.isPaged) return "hasMore: z.boolean()";
    if (property === "url" && descriptor.sensitiveLink) {
      return "url: z.url().refine((value) => value.startsWith(\"https://\"), \"must use HTTPS\")";
    }
    return `${propertyKey(property)}: z.unknown()`;
  });
  // The API spells an absent optional value as null in several places, so null is accepted where absence is:
  // a completed write must not turn ambiguous over a property the receipt does not depend on.
  for (const name of descriptor.optionalArrayProperties) fields.push(`${propertyKey(name)}: z.array(z.unknown()).nullish()`);
  if (descriptor.sensitiveLink) fields.push("expiresInSeconds: z.union([z.string(), z.number()]).refine(value => int64Id.safeParse(value).success).optional()");
  const properties = fields.length === 0 ? "" : ` ${fields.join(", ")} `;
  return `z.looseObject({${properties}})`;
}

function numberLiteral(value) {
  return JSON.stringify(value);
}

function usesInt64(schema) {
  return schema?.type === "integer" && schema.format === "int64"
    || schema?.type === "array" && usesInt64(schema.items);
}

function propertyKey(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function propertyAccess(object, name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? `${object}.${name}` : `${object}[${JSON.stringify(name)}]`;
}

export function buildRawToolIndex(ops) {
  const lines = [];
  lines.push(`// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json`);
  for (const op of ops) lines.push(`export { ${op.operationId}Tool } from "./${slug(op.operationId)}.js";`);
  lines.push(``);
  lines.push(`import type { McpToolDefinition } from "../../runtime/types.js";`);
  for (const op of ops) lines.push(`import { ${op.operationId}Tool } from "./${slug(op.operationId)}.js";`);
  lines.push(``);
  lines.push(`export const rawTools: McpToolDefinition[] = [${ops.map((o) => `${o.operationId}Tool`).join(", ")}];`);
  lines.push(``);
  return lines.join("\n");
}

function createdIdKeyFor(operationId) {
  const keys = {
    createItem: "itemId",
    createItemComment: "itemCommentId",
    createItemGroup: "itemGroupId",
    uploadItemFile: "itemFileId",
  };
  const key = keys[operationId];
  if (key === undefined) throw new Error(`${operationId}: created ID metadata has no receipt target key`);
  return key;
}
