import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { buildRawToolModule } from "./lib/codegen-mcp.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

const cases = [
  ["mcp-get-object.ts", operation({
    operationId: "getWidget",
    path: "/v1/widgets/{widgetId}",
    parameters: [
      parameter("widgetId", "path", { type: "integer", format: "int64" }, true, "Widget identifier."),
      parameter("status", "query", { type: "string", enum: ["OPEN", "DONE"] }, false, "Status filter."),
      parameter("limit", "query", { type: "integer", default: 50 }, false, "Result limit."),
      parameter("labels", "query", { type: "array", items: { type: "string" } }, false, "Labels to match.", true),
    ],
    compactKind: "item",
  })],
  ["mcp-json-post.ts", operation({
    operationId: "createWidget",
    method: "POST",
    path: "/v1/widgets",
    request: {
      kind: "json", required: true, mediaType: "application/json",
      requiredProperties: ["text"], requiredScalarSchemas: { text: { type: "string", minLength: 1 } },
    },
    success: { status: 201, kind: "json-object", mediaType: "application/json" },
    scopes: ["write"],
    readOnly: false,
    idempotent: false,
    mutation: true,
    bodyRequired: true,
  })],
  ["mcp-bodyless-put.ts", operation({
    operationId: "archiveWidget",
    method: "PUT",
    path: "/v1/widgets/{widgetId}/archive",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
    success: { status: 200, kind: "void" },
    scopes: ["write"],
    readOnly: false,
    idempotent: true,
    mutation: true,
  })],
  ["mcp-array-get.ts", operation({
    operationId: "listWidgetFiles",
    path: "/v1/widgets/{widgetId}/files",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
    success: { status: 200, kind: "json-array", mediaType: "application/json" },
    compactKind: "itemFile",
    list: true,
  })],
  ["mcp-destructive.ts", operation({
    operationId: "deleteWidget",
    method: "DELETE",
    path: "/v1/widgets/{widgetId}",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
    success: { status: 204, kind: "void" },
    scopes: ["write", "destructive"],
    readOnly: false,
    destructive: true,
    destructiveHint: true,
    idempotent: true,
    confirmation: "destructive",
    mutation: true,
  })],
  ["mcp-multipart.ts", operation({
    operationId: "uploadWidgetFile",
    method: "POST",
    path: "/v1/widgets/{widgetId}/files",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
    request: {
      kind: "multipart",
      required: true,
      mediaType: "multipart/form-data",
      parts: [{ name: "file", required: true, type: "string", format: "binary" }],
    },
    success: { status: 201, kind: "json-object", mediaType: "application/json" },
    scopes: ["write"],
    readOnly: false,
    idempotent: false,
    compactKind: "itemFile",
    sensitiveOutput: true,
    mutation: true,
  })],
];

for (const [fixture, metadata] of cases) {
  test(`MCP generator exact golden: ${fixture}`, () => {
    const expected = readFileSync(join(root, "test/fixtures/codegen", fixture), "utf8");
    assert.equal(buildRawToolModule(metadata), expected);
  });
}

test("MCP generator has no method/path transport or compaction heuristics", () => {
  const source = readFileSync(join(root, "scripts/lib/codegen-mcp.mjs"), "utf8");
  assert.doesNotMatch(source, /hasBody\s*=\s*op\.method/);
  assert.doesNotMatch(source, /op\.method\s*===\s*["']DELETE["']/);
  assert.doesNotMatch(source, /function pickCompact|op\.path\.includes/);
});

test("MCP generator escapes every template-literal metacharacter in paths", () => {
  const source = buildRawToolModule(operation({
    path: "/v1/widgets\\segment`/{widgetId}",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
  }));
  const pathLine = source.split("\n").find((line) => line.trimStart().startsWith("path:"));
  assert.equal(pathLine, '      path: `/v1/widgets\\\\segment\\`/${encodeURIComponent(String(parsed.widgetId))}`,');
});

test("MCP multipart generation rejects every shape except one required binary file part", () => {
  const base = cases.find(([fixture]) => fixture === "mcp-multipart.ts")[1];
  for (const parts of [
    [],
    [{ name: "upload", required: true, type: "string", format: "binary" }],
    [{ name: "file", required: false, type: "string", format: "binary" }],
    [{ name: "file", required: true, type: "string", format: "text" }],
    [
      { name: "file", required: true, type: "string", format: "binary" },
      { name: "caption", required: false, type: "string" },
    ],
  ]) {
    assert.throws(
      () => buildRawToolModule({ ...base, request: { ...base.request, parts } }),
      /single required binary multipart part named file/,
    );
  }
});

test("MCP generator emits descriptor-driven request and success guards", () => {
  const source = buildRawToolModule(operation({
    operationId: "listPagedWidgets",
    parameters: [parameter("page", "query", { type: "integer", minimum: 1, maximum: 10 }, false, "Page.")],
    request: {
      kind: "json",
      required: true,
      rootKind: "object",
      requiredProperties: ["title", "color"],
    },
    success: {
      status: 200,
      kind: "paged-object",
      rootKind: "object",
      requiredProperties: ["data", "hasMore"],
    },
  }));
  assert.match(source, /page: z\.number\(\)\.int\(\)\.min\(1\)\.max\(10\)/);
  assert.match(source, /const args = z\.strictObject\(/);
  assert.match(source, /title: z\.unknown\(\)\.nonoptional\(\)/);
  assert.match(source, /color: z\.unknown\(\)\.nonoptional\(\)/);
  assert.match(source, /data: z\.array\(z\.unknown\(\)\), hasMore: z\.boolean\(\)/);
  assert.match(source, /rawOutput\.parse\(result\)/);
});

test("MCP generator takes destructiveHint from its own metadata fact, not from the scope class", () => {
  const overwrite = buildRawToolModule(operation({
    operationId: "renameWidget", method: "PUT", scopes: ["write"], readOnly: false, mutation: true,
    destructive: false, destructiveHint: true, confirmation: "none",
  }));
  assert.match(overwrite, /\n {2}scopes: \["write"\],\n/);
  assert.match(overwrite, /\n {4}destructiveHint: true,\n/);
  const additive = buildRawToolModule(operation({
    operationId: "createWidget", method: "POST", scopes: ["write"], readOnly: false, mutation: true,
  }));
  assert.match(additive, /\n {4}destructiveHint: false,\n/);
  const { destructiveHint: _hint, ...unstated } = operation();
  assert.throws(() => buildRawToolModule(unstated), /getWidget: destructiveHint must be a boolean/);
});

test("MCP generator offers includeRaw only for compacted results and leaves the mutation block alone", () => {
  const write = { method: "PUT", scopes: ["write"], readOnly: false, mutation: true, destructiveHint: true };
  const mutateBlock = (source) => source.slice(source.indexOf("ctx.attempt.mutate({"), source.indexOf("    return ctx.respond("));
  const compacted = buildRawToolModule(operation({ ...write, compactKind: "item" }));
  const uncompacted = buildRawToolModule(operation({ ...write, compactKind: "raw" }));
  assert.match(compacted, /\n {2}includeRaw: z\.boolean\(\)\.describe\("[^"]+"\)\.optional\(\),\n\}\);/);
  assert.match(compacted, /return ctx\.respond\(result, \{ compactKind: "item", includeReceipts: true, includeRaw: parsed\.includeRaw === true \}\);/);
  assert.match(compacted, /description: "getWidget fixture description\. Compact by default; includeRaw: true adds the full API payload, including field values\.",/);
  assert.ok(mutateBlock(compacted).length > 100);
  assert.equal(mutateBlock(compacted), mutateBlock(uncompacted));
  assert.doesNotMatch(mutateBlock(compacted), /includeRaw|raw:/);

  const paged = buildRawToolModule(operation({
    compactKind: "board", success: { status: 200, kind: "paged-object", rootKind: "object", requiredProperties: ["data", "hasMore"] },
  }));
  assert.match(paged, /including field definitions and groups\. If rawOmitted is true, retry with a smaller pageSize\.",/);

  for (const excluded of [
    operation({ ...write, compactKind: "raw" }),
    operation({ compactKind: "downloadLink", sensitiveOutput: true }),
    operation({ compactKind: "downloadLink", success: { status: 200, kind: "json-object", sensitiveLink: true } }),
    operation({ ...write, compactKind: "item", success: { status: 200, kind: "void" } }),
  ]) {
    assert.doesNotMatch(buildRawToolModule(excluded), /includeRaw/);
  }
  assert.throws(
    () => buildRawToolModule(operation({
      compactKind: "item", parameters: [parameter("includeRaw", "query", { type: "boolean" }, false, "Upstream flag.")],
    })),
    /getWidget: an API parameter named includeRaw collides with the raw payload flag/,
  );
});

test("MCP generator uses the operation description, not the summary, as the tool description", () => {
  const source = buildRawToolModule(operation({ description: "Delete one widget and every part in it." }));
  assert.match(source, /\n {2}description: "Delete one widget and every part in it\.",\n/);
  assert.doesNotMatch(source, /description: "getWidget fixture"/);
  for (const description of [undefined, "", "  ", 7]) {
    assert.throws(() => buildRawToolModule({ ...operation(), description }), /getWidget: description must be a non-empty string/);
  }
});

function operation(overrides = {}) {
  const operationId = overrides.operationId ?? "getWidget";
  return {
    operationId,
    method: "GET",
    path: "/v1/widgets",
    parameters: [],
    query: [],
    pagination: null,
    request: { kind: "none", required: false },
    success: { status: 200, kind: "json-object", mediaType: "application/json" },
    mcpName: `plaky_${operationId.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`,
    mcpTitle: operationId,
    summary: `${operationId} fixture`,
    description: `${operationId} fixture description.`,
    scopes: ["read"],
    readOnly: true,
    destructive: false,
    destructiveHint: false,
    idempotent: true,
    openWorld: true,
    confirmation: "none",
    compactKind: "raw",
    sensitiveOutput: false,
    list: false,
    mutation: false,
    bodyRequired: false,
    ...overrides,
  };
}

function parameter(name, location, schema, required, description, explode = true) {
  return { name, in: location, required, description, schema, style: location === "path" ? "simple" : "form", explode };
}

test("raw moves record the exact destination group before issuing the mutation", () => {
  const { operations } = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8"));
  const move = operations.find(({ operationId }) => operationId === "moveItemToGroup");
  assert.deepEqual(move.request.targetIdProperties, ["itemGroupId"]);
  const source = buildRawToolModule(move);
  assert.match(source, /targetIds: \{[^\n]*itemGroupId: int64Id\.parse\(parsed\.body\?\.\["itemGroupId"\]\)/);
  assert.match(source, /from "zod";/);
});

const metadataOperations = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8")).operations;

test("raw tools check every ID-array body property that the metadata names and leave the body as written", () => {
  // memberIds and watchers are unknown to the SDK serializer: only the descriptor can put the check here.
  const source = buildRawToolModule(operation({
    operationId: "setWidgetMembers", method: "PUT", path: "/v1/widgets/members",
    request: {
      kind: "json", required: true, mediaType: "application/json", requiredProperties: [], idArrayProperties: ["memberIds", "watchers"],
    },
    success: { status: 200, kind: "void" }, scopes: ["write"], readOnly: false, mutation: true, bodyRequired: true,
  }));
  assert.match(source, /^import \{ int64IdArrays \} from "\.\.\/\.\.\/runtime\/ids\.js";$/m);
  assert.match(source, /^ {2}body: exactJson\(z\.record\(z\.string\(\), z\.unknown\(\)\)\.superRefine\(int64IdArrays\(\["memberIds", "watchers"\]\)\)\)\.describe\(/m);
  assert.match(source, /^ {10}body: parsed\.body,$/m);

  const checked = metadataOperations.filter(({ request }) => request.idArrayProperties !== undefined).map((entry) => {
    const call = `.superRefine(int64IdArrays(${JSON.stringify(entry.request.idArrayProperties).replaceAll(",", ", ")}))`;
    assert.ok(buildRawToolModule(entry).includes(call), entry.operationId);
    return entry.operationId;
  });
  assert.deepEqual(checked, ["createItem", "overrideSubscriptions"]);
  for (const entry of metadataOperations) {
    if (entry.request.idArrayProperties === undefined) assert.ok(!buildRawToolModule(entry).includes("int64IdArrays"), entry.operationId);
  }
});

test("raw tools apply the upload file-name rule to a file-name body property in the input schema only", () => {
  const rename = metadataOperations.find(({ operationId }) => operationId === "updateItemFile");
  assert.deepEqual(rename.request.fileNameProperties, ["name"]);
  const source = buildRawToolModule(rename);
  const plain = buildRawToolModule({ ...rename, request: { ...rename.request, fileNameProperties: undefined } });
  // The rule is one refinement on the property: every other line, the attempt.mutate block included, is the same.
  const [lines, plainLines] = [source.split("\n"), plain.split("\n")];
  assert.deepEqual(lines.filter((line) => !plainLines.includes(line)), [
    'import { uploadFileName } from "../../runtime/upload.js";',
    '  body: exactJson(z.looseObject({ name: z.string().min(1).max(255).superRefine(uploadFileName) })).describe("JSON request body for Update an item file."),',
  ]);
  assert.deepEqual(plainLines.filter((line) => !lines.includes(line)), [
    '  body: exactJson(z.looseObject({ name: z.string().min(1).max(255) })).describe("JSON request body for Update an item file."),',
  ]);
  assert.equal(lines.length, plainLines.length + 1);
  for (const entry of metadataOperations) {
    if (entry.request.fileNameProperties === undefined) assert.ok(!buildRawToolModule(entry).includes("uploadFileName"), entry.operationId);
  }
  // A property the generator cannot check as a required string must stop generation.
  for (const request of [
    { ...rename.request, fileNameProperties: ["description"] },
    { ...rename.request, requiredScalarSchemas: { name: { type: "integer" } } },
  ]) {
    assert.throws(() => buildRawToolModule({ ...rename, request }), /updateItemFile: file-name property .* must be a required string/);
  }
});

test("the MCP generator refuses a request descriptor key that is not classified for it", () => {
  const widget = (request = {}) => operation({
    operationId: "renameWidget", method: "PUT", path: "/v1/widgets/name",
    request: { kind: "json", required: true, mediaType: "application/json", rootKind: "object", requiredProperties: [], allowEmptyObject: true, ...request },
    success: { status: 200, kind: "void" }, scopes: ["write"], readOnly: false, mutation: true, bodyRequired: true,
  });
  assert.doesNotThrow(() => buildRawToolModule(widget()));
  assert.throws(() => buildRawToolModule(widget({ futureRule: ["name"] })),
    /renameWidget: the mcp generator does not classify request\.futureRule; add it to requestDescriptorKeys in scripts\/lib\/codegen-common\.mjs/);
  assert.throws(() => buildRawToolModule(widget({ rootKind: "array" })), /renameWidget: request\.rootKind states what neither generator produces/);
  for (const entry of metadataOperations) assert.doesNotThrow(() => buildRawToolModule(entry), entry.operationId);
});

test("every raw tool with a JSON body checks the caller's own body before any schema copies it, and no other tool does", () => {
  const wrapped = [];
  for (const entry of metadataOperations) {
    const lines = buildRawToolModule(entry).split("\n");
    const body = lines.filter((line) => /^ {2}body: /.test(line));
    if (entry.request.kind !== "json") {
      assert.deepEqual([body, lines.filter((line) => line.includes("exactJson"))], [[], []], entry.operationId);
      continue;
    }
    // One body argument, and its whole schema sits inside exactJson( ... ) so no copy precedes the check.
    assert.equal(body.length, 1, entry.operationId);
    assert.match(body[0], /^ {2}body: exactJson\(z\.(?:record|looseObject)\(.*\)\)\.describe\("JSON request body for [^"]*"\)(?:\.optional\(\))?,$/, entry.operationId);
    assert.ok(lines.includes('import { exactJson } from "../../runtime/exact-json.js";'), entry.operationId);
    // The handler sends the validated body itself, never a rebuilt one.
    assert.deepEqual(lines.filter((line) => /^\s+body[:,]/.test(line) && line !== body[0]), ["          body: parsed.body,"], entry.operationId);
    wrapped.push(entry.operationId);
  }
  assert.deepEqual(wrapped.sort(), [
    "createItem", "createItemComment", "createItemGroup", "moveItemToGroup", "overrideSubscriptions", "replaceCommentReactions",
    "updateItemComment", "updateItemField", "updateItemFields", "updateItemFile", "updateItemGroup",
  ]);
});

test("an optional response array accepts null, and a required property and the created ID stay as they were", () => {
  const source = buildRawToolModule(operation({
    // createItem is one of the four operations with a receipt key for its created ID.
    operationId: "createItem", method: "POST", path: "/v1/widgets",
    request: { kind: "json", required: true, mediaType: "application/json", requiredProperties: [] },
    success: {
      status: 201, kind: "json-object", mediaType: "application/json", rootKind: "object", requiredProperties: ["owner"],
      optionalArrayProperties: ["fields", "tags"], createdIdPointer: "$.id",
    },
    scopes: ["write"], readOnly: false, idempotent: false, mutation: true, bodyRequired: true,
  }));
  assert.match(source, /^const rawOutput = z\.looseObject\(\{ owner: z\.unknown\(\), id: z\.unknown\(\), fields: z\.array\(z\.unknown\(\)\)\.nullish\(\), tags: z\.array\(z\.unknown\(\)\)\.nullish\(\) \}\);$/m);
  assert.match(source, /^ {10}requireCreatedId: true,$/m);
  // The validator still runs inside the attempt, after the response and before the receipt is completed.
  assert.match(source, /\}, ctx\.requestOptions\);\n {8}rawOutput\.parse\(result\);\n {8}return result;\n {6}\},\n {4}\}\);/);
  for (const entry of metadataOperations) {
    assert.ok(!/z\.array\(z\.unknown\(\)\)\.optional\(\)/.test(buildRawToolModule(entry)), entry.operationId);
  }
});

test("the SDK body serializer names exactly the body ID properties that the metadata declares", () => {
  // The SDK writes each named property as exact JSON integers and takes a name ending in "Ids" as an array.
  const sdk = readFileSync(join(root, "sdk/src/runtime/internal/request-builders.ts"), "utf8");
  const map = /const bodyIdFields = new Map<string, readonly string\[\]>\(\[\n([\s\S]*?)\n\]\);/.exec(sdk)[1];
  const serialized = Object.fromEntries([...map.matchAll(/\["(\w+)", (\[[^\]]*\])\]/g)].map(([, id, names]) => [id, JSON.parse(names).sort()]));
  const declared = Object.fromEntries(metadataOperations.flatMap(({ operationId, request }) => {
    const names = [...(request.targetIdProperties ?? []), ...(request.idArrayProperties ?? [])];
    return names.length === 0 ? [] : [[operationId, names.sort()]];
  }));
  assert.deepEqual(serialized, declared);
  for (const { operationId, request } of metadataOperations) {
    for (const name of request.idArrayProperties ?? []) assert.ok(name.endsWith("Ids"), `${operationId}.${name}`);
    for (const name of request.targetIdProperties ?? []) assert.ok(!name.endsWith("Ids"), `${operationId}.${name}`);
  }
});
