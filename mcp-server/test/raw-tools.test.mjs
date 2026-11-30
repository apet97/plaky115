import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import metadata from "../../openapi/plaky115-operation-metadata.json" with { type: "json" };
import { MAX_UPLOAD_FILENAME_BYTES } from "plaky115";
import { MAX_MCP_RAW_BYTES, MAX_MCP_STRUCTURED_BYTES } from "../esm/runtime/compaction.js";
import { docsIndex } from "../esm/runtime/docs-index.js";
import { buildServer } from "../esm/server/index.js";
import { rawTools } from "../esm/tools/raw/index.js";

const byName = new Map(rawTools.map((tool) => [tool.name, tool]));
const operations = new Map(metadata.operations.map((operation) => [operation.mcpName, operation]));

// Generated mode only: no curated tool is mounted, so a raw tool must return the data itself.
async function generated(t, fetch) {
  const calls = t.mock.method(globalThis, "fetch", fetch);
  const { server } = buildServer({
    apiKey: "test-api-key", serverURL: "https://example.test", mode: "generated", scopes: ["read", "write", "destructive"],
  });
  const client = new Client({ name: "raw-tools-test", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => server, { transport: serverTransport, legacy: "reject" });
  t.after(() => handle.close());
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  const validator = new AjvJsonSchemaValidator();
  const call = async (name, args) => {
    const response = await client.callTool({ name, arguments: args });
    if (response.isError !== true) {
      const outcome = validator.getValidator(tools.find((tool) => tool.name === name).outputSchema)(response.structuredContent);
      assert.equal(outcome.valid, true, `${name} result does not match its published output schema`);
    }
    return response;
  };
  return { call, calls, tools };
}

// Literal JSON text: JSON.stringify would round the int64 before it reached the SDK decoder.
function json(text, status = 200) {
  return new Response(text, { status, headers: { "content-type": "application/json" } });
}

const item = { spaceId: 1, boardId: 2, itemId: 3 };
const itemJson = '{"id":3,"title":"Task","group":7,"archived":false,"deleted":false,'
  + '"fields":[{"key":"number-1","type":"NUMBER","title":"Estimate","value":9007199254740993},'
  + '{"key":"status-1","type":"STATUS","title":"Status","value":{"key":"done","label":"Done","color":"#00ff00"}}]}';
const compactItemText = '{"id":3,"title":"Task","group":7,"archived":false,"deleted":false}';
const receipt = (operation, targetIds) => ({
  operation, index: 0, status: "completed", attempted: true, mayHaveCommitted: false, phase: "completed", targetIds,
});
const rawCapable = [
  "plaky_create_item", "plaky_create_item_comment", "plaky_create_item_group", "plaky_get_board", "plaky_get_item",
  "plaky_get_item_file", "plaky_get_item_group", "plaky_get_space", "plaky_list_boards", "plaky_list_item_comments",
  "plaky_list_item_files", "plaky_list_item_groups", "plaky_list_items", "plaky_list_spaces", "plaky_list_subitems",
  "plaky_move_item_to_group", "plaky_update_item_comment", "plaky_update_item_field", "plaky_update_item_fields",
  "plaky_update_item_file", "plaky_update_item_group", "plaky_upload_item_file",
];

test("generated mode returns item field values through plaky_get_item with expand and includeRaw", async t => {
  const { call, calls } = await generated(t, () => json(itemJson));
  const response = await call("plaky_get_item", { ...item, expand: ["fields"], includeRaw: true });
  assert.notEqual(response.isError, true);
  assert.equal(new URL(calls.mock.calls[0].arguments[0]).searchParams.get("expand"), "fields");
  const { raw, ...compact } = response.structuredContent;
  assert.deepEqual(compact, JSON.parse(compactItemText));
  assert.equal(raw.fields.length, 2);
  assert.deepEqual(raw.fields[1].value, { key: "done", label: "Done", color: "#00ff00" });
  // An int64 above 2^53 survives as the exact decimal string, never a rounded number.
  assert.equal(raw.fields[0].value, "9007199254740993");
  assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
});

test("raw tool results without includeRaw are byte-identical to the compact result", async t => {
  const { call } = await generated(t, (url) => json(new URL(String(url)).pathname.endsWith("/items")
    ? `{"data":[${itemJson}],"hasMore":false}` : itemJson));
  for (const args of [{ ...item, expand: ["fields"] }, { ...item, expand: ["fields"], includeRaw: false }]) {
    const response = await call("plaky_get_item", args);
    assert.equal(response.content[0].text, compactItemText);
    assert.equal(JSON.stringify(response.structuredContent), compactItemText);
  }
  const list = await call("plaky_list_items", { spaceId: 1, boardId: 2, expand: ["fields"] });
  assert.equal(list.content[0].text, `{"data":[${compactItemText}],"hasMore":false}`);
  const write = await call("plaky_update_item_field", { ...item, itemFieldKey: "number-1", body: { value: 5 } });
  assert.deepEqual(write.structuredContent, {
    ...JSON.parse(compactItemText),
    receipts: [receipt("updateItemField", { spaceId: "1", boardId: "2", itemId: "3" })],
  });
});

test("plaky_list_items returns field values once for the page and omits an oversize payload", async t => {
  let page = `{"data":[${itemJson}],"hasMore":true}`;
  const { call } = await generated(t, () => json(page));
  const fits = await call("plaky_list_items", { spaceId: 1, boardId: 2, expand: ["fields"], pageSize: 1, includeRaw: true });
  assert.deepEqual(fits.structuredContent.data, [JSON.parse(compactItemText)]);
  assert.equal(fits.structuredContent.hasMore, true);
  assert.equal(fits.structuredContent.raw.data[0].fields[0].value, "9007199254740993");
  assert.equal("rawOmitted" in fits.structuredContent, false);

  const big = JSON.stringify({ id: 4, title: "Big", fields: [{ key: "string-1", type: "STRING", value: "x".repeat(MAX_MCP_RAW_BYTES / 2) }] });
  page = `{"data":[${big},${big},${big}],"hasMore":false}`;
  const omitted = await call("plaky_list_items", { spaceId: 1, boardId: 2, expand: ["fields"], pageSize: 3, includeRaw: true });
  assert.notEqual(omitted.isError, true);
  assert.deepEqual(omitted.structuredContent, {
    data: [{ id: 4, title: "Big" }, { id: 4, title: "Big" }, { id: 4, title: "Big" }], hasMore: false, rawOmitted: true,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(omitted)) < MAX_MCP_STRUCTURED_BYTES);
});

test("a raw mutation returns the stored payload together with its receipts", async t => {
  const { call, calls } = await generated(t, () => json(itemJson));
  const response = await call("plaky_update_item_field", {
    ...item, itemFieldKey: "number-1", body: { value: "9007199254740993" }, includeRaw: true,
  });
  assert.notEqual(response.isError, true);
  assert.equal(calls.mock.callCount(), 1);
  const { raw, receipts, ...compact } = response.structuredContent;
  assert.deepEqual(compact, JSON.parse(compactItemText));
  assert.equal(raw.fields[0].value, "9007199254740993");
  assert.deepEqual(receipts, [receipt("updateItemField", { spaceId: "1", boardId: "2", itemId: "3" })]);
});

test("raw payloads are redacted and array results publish raw in their output schema", async t => {
  const secret = ["pl", "k_", "raw_payload_secret"].join("");
  const { call } = await generated(t, () => json(JSON.stringify([
    { id: 9, content: `note ${secret}`, updatedAt: null, reactions: [{ value: "1f44d" }], replies: [{ id: 10, content: "reply" }] },
  ])));
  const response = await call("plaky_list_item_comments", { ...item, includeRaw: true });
  assert.notEqual(response.isError, true);
  assert.deepEqual(response.structuredContent.data, [{ id: 9, content: "note [REDACTED_PLAKY_API_KEY]" }]);
  assert.deepEqual(response.structuredContent.raw[0].reactions, [{ value: "1f44d" }]);
  assert.equal(response.structuredContent.raw[0].replies[0].content, "reply");
  assert.equal(response.structuredContent.raw[0].updatedAt, null);
  assert.ok(!JSON.stringify(response).includes(secret));
});

test("includeRaw is offered exactly where a result is compacted and is rejected elsewhere before fetch", async t => {
  const { call, calls, tools } = await generated(t, (url, init) => {
    if (String(url).endsWith("/download")) return json('{"url":"https://download.example.test/file","expiresInSeconds":60}');
    return init.method === "GET" ? json('{"data":[],"hasMore":false}') : new Response(null, { status: 200 });
  });
  const offered = tools.filter((tool) => "includeRaw" in tool.inputSchema.properties).map((tool) => tool.name).sort();
  assert.deepEqual(offered, rawCapable);
  for (const tool of tools) {
    const operation = operations.get(tool.name);
    const expected = operation.success.kind !== "void" && operation.sensitiveOutput !== true && operation.compactKind !== "raw";
    assert.equal(offered.includes(tool.name), expected, tool.name);
    if (!expected) continue;
    assert.equal(tool.inputSchema.properties.includeRaw.type, "boolean", tool.name);
    assert.equal(tool.inputSchema.required?.includes("includeRaw") ?? false, false, tool.name);
    assert.match(tool.description, /Compact by default; includeRaw: true adds the full API payload/, tool.name);
    assert.equal(/rawOmitted.*smaller pageSize/.test(tool.description), operation.pagination !== undefined, tool.name);
  }
  assert.match(tools.find((tool) => tool.name === "plaky_get_item").description, /field values/);
  assert.match(tools.find((tool) => tool.name === "plaky_get_board").description, /field definitions/);

  const rejected = [
    ["plaky_get_item_file_download", { ...item, itemFileId: 4 }],
    ["plaky_delete_item", item],
    ["plaky_override_subscriptions", { ...item, body: { userIds: [], teamIds: [] } }],
    ["plaky_list_users", {}],
  ];
  for (const [name, args] of rejected) {
    assert.notEqual((await call(name, args)).isError, true, name);
    const before = calls.mock.callCount();
    const response = await call(name, { ...args, includeRaw: true });
    assert.equal(response.isError, true, name);
    assert.equal(calls.mock.callCount(), before, name);
    // The sensitive tool reports a fixed message; the others name the rejected key.
    assert.match(response.content[0].text, name === "plaky_get_item_file_download" ? /Invalid download request/ : /includeRaw/, name);
    assert.equal(response.structuredContent?.raw, undefined, name);
  }
});

test("a failed raw call never carries the raw payload in its error", async t => {
  const body = '{"errorCode":40010004,"errorLabel":"ILLEGAL_ATTRIBUTE_VALUE","message":"rejected","status":400,"fields":[{"value":1}]}';
  const { call } = await generated(t, () => json(body, 400));
  for (const [name, args] of [
    ["plaky_get_item", { ...item, includeRaw: true }],
    ["plaky_update_item_field", { ...item, itemFieldKey: "number-1", body: { value: "x" }, includeRaw: true }],
  ]) {
    const response = await call(name, args);
    assert.equal(response.isError, true, name);
    assert.deepEqual(Object.keys(response.structuredContent), ["error"], name);
    assert.equal("raw" in response.structuredContent.error, false, name);
    assert.equal("rawOmitted" in response.structuredContent.error, false, name);
    assert.ok(!response.content[0].text.includes('"fields"'), name);
  }
});

test("destructiveHint is false only for additive raw tools and the destructive scope stays on six", () => {
  const additive = ["plaky_create_item", "plaky_create_item_comment", "plaky_create_item_group", "plaky_upload_item_file"];
  const guarded = [
    "plaky_archive_item_group", "plaky_delete_item", "plaky_delete_item_comment",
    "plaky_delete_item_file", "plaky_delete_item_group", "plaky_override_subscriptions",
  ];
  // Every operation reaches the Plaky API, which is outside this server.
  for (const tool of rawTools) assert.equal(tool.annotations.openWorldHint, true, tool.name);
  const writes = rawTools.filter((tool) => !tool.annotations.readOnlyHint);
  assert.equal(writes.length, 17);
  assert.deepEqual(writes.filter((tool) => !tool.annotations.destructiveHint).map((tool) => tool.name).sort(), additive);
  assert.deepEqual(rawTools.filter((tool) => tool.scopes.includes("destructive")).map((tool) => tool.name).sort(), guarded);
  for (const name of guarded) assert.equal(operations.get(name).confirmation, "destructive", name);
  for (const tool of rawTools) {
    if (tool.annotations.readOnlyHint) assert.equal(tool.annotations.destructiveHint, false, tool.name);
    if (!guarded.includes(tool.name)) assert.equal(operations.get(tool.name).confirmation, "none", tool.name);
  }
  // A repeated move changes the item's ranking and a repeated comment update moves updatedAt, so
  // beside the creates and the upload those two are the non-idempotent tools.
  assert.deepEqual(rawTools.filter((tool) => !tool.annotations.idempotentHint).map((tool) => tool.name).sort(),
    [...additive, "plaky_move_item_to_group", "plaky_update_item_comment"].sort());
  assert.match(byName.get("plaky_move_item_to_group").description, /Each call repositions the item: its ranking changes/);
  assert.match(byName.get("plaky_update_item_comment").description, /A repeat with the same text still moves updatedAt\./);
});

test("each raw tool description carries the operation description from metadata", () => {
  assert.equal(operations.size, 35);
  for (const [name, operation] of operations) {
    assert.ok(byName.get(name).description.startsWith(operation.description), name);
  }
  assert.match(byName.get("plaky_delete_item_group").description, /every item in it/);
  assert.match(byName.get("plaky_archive_item_group").description, /no public unarchive/);
  assert.match(byName.get("plaky_override_subscriptions").description, /Empty arrays remove everyone/);
  assert.match(byName.get("plaky_update_item_field").description, /\{"value": null\} clears it/);
});

test("API errors keep the Plaky label and bounded violations for the three live error shapes", async t => {
  const secret = ["pl", "k_", "violation_secret"].join("");
  const violations = [
    { fieldName: "color", message: "must not be null" },
    { fieldName: `${"f".repeat(200)}`, message: `${"m".repeat(300)} ${secret}` },
    { fieldName: 7, message: `leaked ${secret}` },
    "not an object", null, { other: true },
    ...Array.from({ length: 12 }, (_, index) => ({ fieldName: `field${index}`, message: "invalid" })),
  ];
  let body;
  const { call, calls } = await generated(t, () => json(body, 400));
  const group = { spaceId: 1, boardId: 2, itemGroupId: 4, body: { title: "Review", ranking: "a", color: "#3366FF" } };
  const failed = {
    operation: "updateItemGroup", index: 0, status: "failed", attempted: true, mayHaveCommitted: false, phase: "response",
    targetIds: { spaceId: "1", boardId: "2", itemGroupId: "4" },
  };
  const base = { category: "api", retryable: false, status: 400, attempted: true, mayHaveCommitted: false, phase: "response" };

  // Validation shape: errorCode, errorLabel and violations, with no message or status.
  body = JSON.stringify({ errorCode: 6000000, errorLabel: "INVALID_ARGUMENT", violations });
  const validation = (await call("plaky_update_item_group", group)).structuredContent.error;
  assert.deepEqual(validation, {
    ...base, name: "PlakyValidationError", message: "INVALID_ARGUMENT", code: 6000000,
    label: "INVALID_ARGUMENT",
    violations: [
      { fieldName: "color", message: "must not be null" },
      { fieldName: "f".repeat(128), message: "m".repeat(256) },
      { message: "leaked [REDACTED_PLAKY_API_KEY]" },
      ...Array.from({ length: 5 }, (_, index) => ({ fieldName: `field${index}`, message: "invalid" })),
    ],
    receipts: [{ ...failed, error: { name: "PlakyValidationError", message: "INVALID_ARGUMENT" } }],
  });

  // Domain shape: errorCode, errorLabel, message and status.
  body = '{"errorCode":40010004,"errorLabel":"ILLEGAL_ATTRIBUTE_VALUE","message":"Dependency attribute values are not supported via the public API","status":400}';
  const domain = (await call("plaky_update_item_group", group)).structuredContent.error;
  const message = "Dependency attribute values are not supported via the public API";
  assert.deepEqual(domain, {
    ...base, name: "PlakyValidationError", message, code: 40010004, label: "ILLEGAL_ATTRIBUTE_VALUE",
    receipts: [{ ...failed, error: { name: "PlakyValidationError", message } }],
  });

  // RFC 7807 shape: no label and no violations to carry.
  body = '{"detail":"Failed to convert pageSize","instance":"/v1/public/spaces","status":400,"title":"Bad Request"}';
  const problem = (await call("plaky_list_spaces", {})).structuredContent.error;
  assert.deepEqual(problem, { category: "api", name: "PlakyValidationError", message: "Failed to convert pageSize", retryable: false, status: 400 });

  // The download tool keeps its fixed error and discloses neither field.
  body = JSON.stringify({ errorCode: 6000000, errorLabel: "INVALID_ARGUMENT", violations });
  const download = await call("plaky_get_item_file_download", { ...item, itemFileId: 4 });
  assert.deepEqual(download.structuredContent.error, {
    category: "api", name: "DownloadError", message: "Download link request failed.", retryable: false, status: 400,
  });
  assert.equal(calls.mock.callCount(), 4);
  for (const response of [validation, domain, problem]) assert.ok(!JSON.stringify(response).includes(secret));
});

// Toolkit policy: the API accepts {} for both operations, where it clears the value or removes every subscriber.
async function requiresBodyProperties(t, name, operation, base, incomplete, complete, sent, reply) {
  const { call, calls } = await generated(t, (_url, init) => reply?.()
    ?? (init.method === "PATCH" ? json(itemJson) : new Response(null, { status: 200 })));
  for (const body of incomplete) {
    const response = await call(name, { ...base, body });
    const label = JSON.stringify(body);
    assert.equal(response.isError, true, label);
    const { error } = response.structuredContent;
    assert.deepEqual([error.category, error.phase, error.attempted, error.mayHaveCommitted], ["validation", "preflight", false, false], label);
    assert.deepEqual(error.receipts.map((entry) => [entry.operation, entry.status, entry.attempted]), [[operation, "failed", false]], label);
  }
  assert.equal(calls.mock.callCount(), 0);
  assert.notEqual((await call(name, { ...base, body: complete })).isError, true);
  assert.equal(calls.mock.callCount(), 1);
  assert.equal(calls.mock.calls[0].arguments[1].body, sent);
}

test("plaky_update_item_field rejects a body without value before fetch and still sends an explicit null", async t => {
  await requiresBodyProperties(t, "plaky_update_item_field", "updateItemField", { ...item, itemFieldKey: "number-1" },
    [{}, { vlaue: 1 }], { value: null }, '{"value":null}');
});

test("plaky_override_subscriptions rejects a body missing either array before fetch and still sends empty arrays", async t => {
  await requiresBodyProperties(t, "plaky_override_subscriptions", "overrideSubscriptions", item,
    [{}, { userIds: [5] }, { teamIds: [] }], { userIds: [], teamIds: [] }, '{"userIds":[],"teamIds":[]}');
});

test("plaky_override_subscriptions rejects a null array or a non-ID element before fetch and sends accepted IDs as exact integers", async t => {
  await requiresBodyProperties(t, "plaky_override_subscriptions", "overrideSubscriptions", item,
    [{ userIds: null, teamIds: [] }, { userIds: ["abc"], teamIds: [] }, { userIds: [], teamIds: [1.5] }],
    { userIds: ["5", "9007199254740993"], teamIds: [7, 7] }, '{"userIds":[5,9007199254740993],"teamIds":[7,7]}');
});

test("plaky_update_item_file applies the upload file-name rule before fetch and sends an accepted name unchanged", async t => {
  const upload = metadata.operations.find(({ operationId }) => operationId === "uploadItemFile");
  assert.equal(upload.request.filenamePolicy.maxUtf8Bytes, MAX_UPLOAD_FILENAME_BYTES);
  // 128 two-byte characters are 256 UTF-8 bytes: inside the 255-character schema limit, over the file-name limit.
  const refused = [".", "..", "a/b", "a\\b", "a\u0001b", "a\u007fb", "é".repeat(128)];
  const name = "Résumé (final) v2.tar.gz";
  await requiresBodyProperties(t, "plaky_update_item_file", "updateItemFile", { ...item, itemFileId: 4 },
    refused.map((value) => ({ name: value, description: "d" })), { name, description: "d" }, JSON.stringify({ name, description: "d" }),
    () => json('{"id":4,"name":"stored.txt"}'));
});

test("each operation docs entry carries the same description beside its summary", () => {
  for (const operation of operations.values()) {
    const entry = docsIndex.find((candidate) => candidate.id === `op:${operation.operationId}`);
    assert.ok(entry.text.startsWith(`${operation.summary}\n${operation.description}\nPath: `), operation.operationId);
  }
});
