// Coupled traces for the MutationReceipts model: what a generated mutation tool delivers after the write
// completed (Respond and ToToolErrorResponse) and before anything was sent (FailedBeforeSend).
// scripts/verify-formal.mjs binds these exact titles. Plaky is a local fixture and MCP runs over loopback HTTP.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { z } from "zod";
import { MAX_MCP_RAW_BYTES, MAX_MCP_STRUCTURED_BYTES } from "../esm/runtime/compaction.js";
import { startPlakyHttpServer } from "../esm/server/index.js";
import { selectTools } from "../esm/server/modes.js";

const apiKey = "formal-results-plaky-fixture-key";
const token = "formal-results-bearer-fixture-value";
const revision = "2026-07-28";
const ids = { spaceId: 1, boardId: 2, itemId: 3 };
const targets = { spaceId: "1", boardId: "2", itemId: "3" };

async function fixture(t, reply) {
  const requests = [];
  const upstream = createServer((req, res) => {
    const parts = [];
    req.on("data", part => parts.push(part)).on("end", () => {
      const entry = { method: req.method, path: new URL(req.url, "http://upstream.test").pathname, body: Buffer.concat(parts).toString() };
      requests.push(entry);
      const answer = reply(entry);
      if (answer === undefined) return res.destroy();
      const text = answer.text ?? JSON.stringify(answer.body);
      res.writeHead(answer.status, { "content-type": "application/json" }).end(text);
    });
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const server = await startPlakyHttpServer({
    apiKey, authToken: token, mode: "all", scopes: ["read", "write", "destructive"], host: "127.0.0.1", port: 0,
    serverURL: `http://127.0.0.1:${upstream.address().port}`, responseMode: "json",
  });
  t.after(server.close);
  let id = 0;
  // One tools/call exchange. The result is returned with the size of the response body as sent.
  // `rewrite` edits the serialized request, for JSON text that no JavaScript value serializes to.
  async function call(name, args, rewrite = text => text) {
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": revision,
      "io.modelcontextprotocol/clientInfo": { name: "formal-results", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const response = await fetch(server.url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": name,
      },
      body: rewrite(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args, _meta } })),
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    const message = JSON.parse(text);
    assert.ok(message.result, text);
    return { ...message.result, bytes: Buffer.byteLength(text), text };
  }
  return { requests, call };
}

const receiptFacts = receipts => receipts.map(receipt =>
  [receipt.operation, receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]);

// A failure delivered after the write completed: the completed receipt, its exact target IDs and no retry advice.
function completedButUndelivered(result, operation, targetIds, label) {
  assert.equal(result.isError, true, label);
  const { error } = result.structuredContent;
  assert.deepEqual([error.attempted, error.mayHaveCommitted, error.retryable, error.phase], [true, false, false, "completed"], label);
  assert.deepEqual(receiptFacts(error.receipts), [[operation, "completed", "completed", true, false, targetIds]], label);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, label);
  assert.ok(result.bytes < MAX_MCP_STRUCTURED_BYTES, label);
}

const createdId = "9223372036854775807";
// The raw tools that accept includeRaw and return an item: a create, which adds the created ID to its receipt,
// and an update of an existing target.
const writes = [
  { name: "plaky_create_item", operation: "createItem", args: { spaceId: 1, boardId: 2, body: {} }, status: 201,
    targetIds: { spaceId: "1", boardId: "2", itemId: createdId }, wire: "POST /v1/public/spaces/1/boards/2/items" },
  { name: "plaky_update_item_field", operation: "updateItemField", args: { ...ids, itemFieldKey: "status", body: { value: "Done" } }, status: 200,
    targetIds: targets, wire: "PATCH /v1/public/spaces/1/boards/2/items/3/fields/status" },
];

test("includeRaw on a completed write returns the payload inside its bound and only the receipt beyond it", { timeout: 30_000 }, async t => {
  let payload;
  const { requests, call } = await fixture(t, () => payload);
  for (const write of writes) {
    for (const [label, filler, omitted] of [
      ["raw payload inside the bound", "x".repeat(1024), false],
      ["raw payload over the bound", "x".repeat(MAX_MCP_RAW_BYTES), true],
    ]) {
      const before = requests.length;
      const body = { id: createdId, title: "Fixture", fields: [{ key: "notes", value: filler }] };
      payload = { status: write.status, text: JSON.stringify(body).replace(`"${createdId}"`, createdId) };
      const result = await call(write.name, { ...write.args, includeRaw: true });
      assert.notEqual(result.isError, true, write.name + ": " + label);
      const { receipts, raw, rawOmitted, ...compact } = result.structuredContent;
      assert.deepEqual(receiptFacts(receipts), [[write.operation, "completed", "completed", true, false, write.targetIds]], label);
      assert.deepEqual(compact, { id: createdId, title: "Fixture" }, label);
      assert.deepEqual([raw, rawOmitted], omitted ? [undefined, true] : [body, undefined], label);
      assert.doesNotMatch(result.text, /retryable/, label);
      assert.deepEqual(requests.slice(before).map(entry => entry.method + " " + entry.path), [write.wire], label);

      const plain = await call(write.name, write.args);
      assert.deepEqual(plain.structuredContent, { ...compact, receipts }, label);
    }
  }
});

test("includeRaw on a completed write whose result exceeds the response limit returns its bounded receipt", { timeout: 30_000 }, async t => {
  let payload;
  const { requests, call } = await fixture(t, () => payload);
  for (const write of writes) {
    const body = { id: createdId, title: "T".repeat(MAX_MCP_STRUCTURED_BYTES), fields: [] };
    payload = { status: write.status, text: JSON.stringify(body).replace(`"${createdId}"`, createdId) };
    for (const includeRaw of [true, false]) {
      const before = requests.length;
      const result = await call(write.name, { ...write.args, includeRaw });
      completedButUndelivered(result, write.operation, write.targetIds, write.name);
      assert.equal(result.structuredContent.error.name, "McpResponseLimitError");
      assert.ok(result.bytes < 8 * 1024, write.name);
      assert.equal(requests.length - before, 1, write.name);
    }
  }
});

test("includeRaw on a completed write that fails output validation or compaction returns the completed receipt", { timeout: 30_000 }, async t => {
  let payload;
  const { requests, call } = await fixture(t, () => payload);
  const tools = selectTools("generated");
  for (const write of writes) {
    // Compaction keeps none of the keys an item output schema constrains, so no Plaky payload makes a compacted
    // result invalid. The failure is injected at the schema: a closed one that has no raw key.
    const tool = tools.find(candidate => candidate.name === write.name);
    const declared = tool.outputSchema;
    const body = { id: createdId, title: "Fixture", fields: [] };
    payload = { status: write.status, text: JSON.stringify(body).replace(`"${createdId}"`, createdId) };
    let before = requests.length;
    tool.outputSchema = z.strictObject({ id: z.unknown(), title: z.unknown(), receipts: z.array(z.unknown()) });
    try {
      const accepted = await call(write.name, write.args);
      assert.notEqual(accepted.isError, true, write.name);
      const result = await call(write.name, { ...write.args, includeRaw: true });
      completedButUndelivered(result, write.operation, write.targetIds, write.name + " output validation");
      assert.doesNotMatch(result.text, /Fixture/);
    } finally {
      tool.outputSchema = declared;
    }
    assert.equal(requests.length - before, 2, write.name);

    // A page-shaped body from a completed write is refused by compaction.
    before = requests.length;
    payload = { status: write.status, body: { id: 12, data: "not-a-page", hasMore: false } };
    const result = await call(write.name, { ...write.args, includeRaw: true });
    completedButUndelivered(result, write.operation, { ...write.targetIds, ...(write.status === 201 ? { itemId: "12" } : {}) }, write.name + " compaction");
    assert.equal(requests.length - before, 1, write.name);
  }
});

test("a success body that fails the tool's own response schema is delivered as ambiguous and never retryable", { timeout: 30_000 }, async t => {
  const { requests, call } = await fixture(t, entry => ({ status: entry.method === "POST" ? 201 : 200, body: { id: 12, fields: "not-an-array" } }));
  for (const write of writes) {
    const before = requests.length;
    const result = await call(write.name, { ...write.args, includeRaw: true });
    assert.equal(result.isError, true, write.name);
    const { error } = result.structuredContent;
    assert.deepEqual([error.attempted, error.mayHaveCommitted, error.retryable, error.phase], [true, true, false, "response"], write.name);
    const { itemId: _created, ...known } = write.targetIds;
    assert.deepEqual(receiptFacts(error.receipts),
      [[write.operation, "ambiguous", "response", true, true, write.status === 201 ? known : write.targetIds]], write.name);
    assert.equal(requests.length - before, 1, write.name);
  }
});

test("an incomplete update-field or override-subscriptions body is refused before any request", { timeout: 30_000 }, async t => {
  const { requests, call } = await fixture(t, entry => entry.method === "PUT" ? { status: 200, text: "" } : { status: 200, body: { id: 3 } });
  const field = body => ["plaky_update_item_field", { ...ids, itemFieldKey: "status", body }];
  const subscriptions = body => ["plaky_override_subscriptions", { ...ids, body }];
  // One row per refused request. A surface that gains the same rule adds its rows here.
  for (const [name, args] of [
    field({}),
    field({ values: "Done" }),
    subscriptions({}),
    subscriptions({ userIds: [] }),
    subscriptions({ teamIds: [] }),
  ]) {
    const label = name + " " + JSON.stringify(args.body);
    for (const input of [args, ...(name === "plaky_update_item_field" ? [{ ...args, includeRaw: true }] : [])]) {
      const result = await call(name, input);
      assert.equal(result.isError, true, label);
      const { error } = result.structuredContent;
      assert.deepEqual([error.category, error.attempted, error.mayHaveCommitted, error.retryable, error.phase],
        ["validation", false, false, false, "preflight"], label);
      assert.deepEqual(error.receipts.map(receipt => [receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted]),
        [["failed", "preflight", false, false]], label);
      assert.deepEqual(requests, [], label);
    }
  }
  // The complete bodies are sent, including the null that clears a field and the empty arrays that remove everyone.
  for (const [[name, args], operation, wire] of [
    [field({ value: null }), "updateItemField", "PATCH /v1/public/spaces/1/boards/2/items/3/fields/status"],
    [subscriptions({ userIds: [], teamIds: [] }), "overrideSubscriptions", "PUT /v1/public/spaces/1/boards/2/items/3/subscriptions"],
  ]) {
    const before = requests.length;
    const result = await call(name, args);
    assert.notEqual(result.isError, true, name);
    assert.deepEqual(receiptFacts(result.structuredContent.receipts), [[operation, "completed", "completed", true, false, targets]], name);
    assert.deepEqual(requests.slice(before).map(entry => [entry.method + " " + entry.path, JSON.parse(entry.body)]), [[wire, args.body]], name);
  }
});

test("a tool body that cannot be sent as written is refused before any request", { timeout: 30_000 }, async t => {
  const { requests, call } = await fixture(t, entry => entry.path.endsWith("/subscriptions") ? { status: 200, text: "" }
    : { status: entry.method === "POST" ? 201 : 200, body: { id: 3, title: "Entity", name: "Entity", fields: [], groups: [] } });
  const board = { spaceId: 1, boardId: 2 };
  // JSON.parse reads the literal 1e999 as Infinity, and "\ud800" as an unpaired surrogate.
  const overflow = text => text.replaceAll('"1e999"', "1e999");
  const workflow = (workflowId, input, dryRun) => ["plaky_execute_mutation_workflow", { workflowId, input, dryRun }];
  // One row per refused request: [tool, arguments, rewrite of the serialized request].
  const refused = [
    // Values the SDK serializer refuses (refuseUnfaithfulValue in serializeBody and snapshotBody).
    ["plaky_update_item_field", { ...ids, itemFieldKey: "number-1", body: { value: "1e999" } }, overflow],
    ["plaky_update_item_fields", { ...ids, body: { "number-1": { nested: ["1e999"] } } }, overflow],
    ["plaky_create_item", { ...board, body: { title: "t", fields: { "number-1": "1e999" } } }, overflow],
    ["plaky_update_item_fields", { ...ids, body: { "text-1": "a\ud800b" } }],
    ["plaky_update_item_fields", { ...ids, body: { "a\ud800b": "text" } }],
    ["plaky_create_item", { ...board, body: { title: "a\ud800b" } }],
    // Arrays of int64 IDs the metadata names (request.idArrayProperties, enforced by int64IdArrays).
    ["plaky_create_item", { ...board, body: { title: "t", subscribedUserIds: ["x"] } }],
    ["plaky_create_item", { ...board, body: { title: "t", subscribedTeamIds: [1.5] } }],
    ["plaky_create_item", { ...board, body: { title: "t", subscribedUserIds: null } }],
    ["plaky_create_item", { ...board, body: { title: "t", subscribedUserIds: ["9223372036854775808"] } }],
    ["plaky_override_subscriptions", { ...ids, body: { userIds: [1], teamIds: ["-1"] } }],
    ["plaky_override_subscriptions", { ...ids, body: { userIds: "1", teamIds: [] } }],
    // A stored file name (request.fileNameProperties, enforced by uploadFileName).
    ["plaky_update_item_file", { ...ids, itemFileId: 6, body: { name: "a/b.txt" } }],
    ["plaky_update_item_file", { ...ids, itemFileId: 6, body: { name: ".." } }],
    // An upload whose file name or media type the multipart part would not carry as written.
    ["plaky_upload_item_file", { ...ids, fileName: "a\ud800b.txt", fileBase64: "eA==" }],
    ["plaky_upload_item_file", { ...ids, fileName: "a.txt", fileBase64: "eA==", contentType: 'text/plain; name="é"' }],
    // The curated workflows refuse the same bodies for a preview and for an execution, whole.
    ...[true, false].flatMap(dryRun => [
      workflow("items.overrideSubscriptions", { ...ids, userIds: [] }, dryRun),
      workflow("items.overrideSubscriptions", { ...ids, teamIds: [] }, dryRun),
      [...workflow("items.bulkUpdate", { ...board, updates: [{ itemId: "3", body: { Estimate: 1 } }, { itemId: "4", body: { Estimate: "1e999" } }] }, dryRun), overflow],
      workflow("items.bulkUpdate", { ...board, updates: [{ itemId: "3", body: { Notes: "fine" } }, { itemId: "4", body: { Notes: "a\ud800b" } }] }, dryRun),
    ]),
  ];
  for (const [name, args, rewrite] of refused) {
    const label = name + " " + JSON.stringify(args.body ?? args);
    const result = await call(name, args, rewrite);
    assert.equal(result.isError, true, label);
    const { error } = result.structuredContent;
    assert.deepEqual([error.attempted, error.mayHaveCommitted, error.retryable, error.phase], [false, false, false, "preflight"], label);
    assert.ok(error.receipts.length > 0, label);
    assert.deepEqual(error.receipts.map(receipt => [receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted]),
      error.receipts.map(() => ["failed", "preflight", false, false]), label);
    assert.equal(result.text.includes("\\ud800"), false, label);
    assert.deepEqual(requests, [], label);
  }

  // The bodies beside them are sent once, exactly as written.
  const exact = "9223372036854775807";
  for (const [name, args, rewrite, operation, wire, sent] of [
    ["plaky_update_item_field", { ...ids, itemFieldKey: "number-1", body: { value: "1e999" } }, text => text.replaceAll('"1e999"', "1e308"),
      "updateItemField", "PATCH /v1/public/spaces/1/boards/2/items/3/fields/number-1", '{"value":1e+308}'],
    ["plaky_create_item", { ...board, body: { title: "a\u{1f600}b", subscribedUserIds: [1, exact], subscribedTeamIds: [] } }, undefined,
      "createItem", "POST /v1/public/spaces/1/boards/2/items", `{"title":"a\u{1f600}b","subscribedUserIds":[1,${exact}],"subscribedTeamIds":[]}`],
    ["plaky_override_subscriptions", { ...ids, body: { userIds: [exact], teamIds: [2] } }, undefined,
      "overrideSubscriptions", "PUT /v1/public/spaces/1/boards/2/items/3/subscriptions", `{"userIds":[${exact}],"teamIds":[2]}`],
    ["plaky_update_item_file", { ...ids, itemFileId: 6, body: { name: "report 2.txt" } }, undefined,
      "updateItemFile", "PUT /v1/public/spaces/1/boards/2/items/3/files/6", '{"name":"report 2.txt"}'],
  ]) {
    const before = requests.length;
    const result = await call(name, args, rewrite);
    assert.notEqual(result.isError, true, name + ": " + result.text.slice(0, 400));
    assert.deepEqual(result.structuredContent.receipts.map(receipt => [receipt.operation, receipt.status, receipt.attempted, receipt.mayHaveCommitted]),
      [[operation, "completed", true, false]], name);
    assert.deepEqual(requests.slice(before).map(entry => [entry.method + " " + entry.path, entry.body]), [[wire, sent]], name);
  }
  const before = requests.length;
  const upload = await call("plaky_upload_item_file", { ...ids, fileName: "a b.txt", fileBase64: "eA==", contentType: 'text/plain; name="e"' });
  assert.notEqual(upload.isError, true, upload.text.slice(0, 400));
  assert.deepEqual(upload.structuredContent.receipts.map(receipt => [receipt.status, receipt.attempted]), [["completed", true]]);
  const [sent, ...others] = requests.slice(before);
  assert.deepEqual([sent.method + " " + sent.path, others], ["POST /v1/public/spaces/1/boards/2/items/3/files", []]);
  assert.match(sent.body, /filename="a b\.txt"\r\nContent-Type: text\/plain; ?name="e"\r\n\r\nx\r\n/);
});

test("a rejected write with a hostile error body still delivers the bounded definite rejection receipt", { timeout: 30_000 }, async t => {
  let payload;
  const { requests, call } = await fixture(t, () => payload);
  const long = "v".repeat(4 * 1024);
  for (const [label, body, violations] of [
    ["violations that are text", { errorCode: 400, errorLabel: "INVALID_ARGUMENT", violations: "value" }, undefined],
    ["violations that are one object", { errorLabel: "INVALID_ARGUMENT", violations: { fieldName: "value", message: "must not be null" } }, undefined],
    ["entries that are not objects", { errorLabel: "INVALID_ARGUMENT", violations: [null, 5, "text", [], { fieldName: {}, message: [] }] }, undefined],
    ["more and longer entries than the bound", { errorLabel: long, violations: Array.from({ length: 200 }, () => ({ fieldName: long, message: long, extra: long })) }, 8],
    ["a label that is not text", { errorLabel: { nested: long }, violations: [{ fieldName: "value", message: "must not be null" }] }, 1],
  ]) {
    payload = { status: 400, body };
    const before = requests.length;
    const result = await call("plaky_update_item_field", { ...ids, itemFieldKey: "status", body: { value: "Done" }, includeRaw: true });
    assert.equal(result.isError, true, label);
    const { error } = result.structuredContent;
    assert.deepEqual([error.status, error.attempted, error.mayHaveCommitted, error.retryable, error.phase], [400, true, false, false, "response"], label);
    assert.deepEqual(receiptFacts(error.receipts), [["updateItemField", "failed", "response", true, false, targets]], label);
    assert.equal(error.violations?.length, violations, label);
    for (const violation of error.violations ?? []) {
      assert.deepEqual(Object.keys(violation).filter(key => key !== "fieldName" && key !== "message"), [], label);
      assert.ok((violation.fieldName ?? "").length <= 128 && (violation.message ?? "").length <= 256, label);
    }
    assert.ok((error.label ?? "").length <= 128, label);
    assert.ok(result.bytes < 16 * 1024, label);
    assert.equal(requests.length - before, 1, label);
  }
});

test("a response body or transport failure that quotes the configured key leaves the receipt classification unchanged", { timeout: 30_000 }, async t => {
  let payload;
  const { requests, call } = await fixture(t, () => payload);
  const upstreamFetch = globalThis.fetch;
  let transportDetail;
  // The MCP server and this trace share the process, so only requests that carry the Plaky key are intercepted.
  t.mock.method(globalThis, "fetch", (input, init) => {
    const toPlaky = new Headers(init?.headers).has("x-api-key");
    if (!toPlaky || transportDetail === undefined) return upstreamFetch(input, init);
    requests.push({ method: init.method, path: new URL(String(input)).pathname, body: "" });
    return Promise.reject(Object.assign(new TypeError("fetch failed for " + transportDetail), {
      cause: new Error("connect refused: " + transportDetail), request: { headers: { "x-api-key": transportDetail } },
    }));
  });
  const outcome = async () => {
    const before = requests.length;
    const result = await call("plaky_create_item", { spaceId: 1, boardId: 2, body: {}, includeRaw: true });
    assert.equal(result.isError, true);
    assert.equal(result.text.includes(apiKey), false);
    const { error } = result.structuredContent;
    return {
      name: error.name, category: error.category, status: error.status, attempted: error.attempted,
      mayHaveCommitted: error.mayHaveCommitted, retryable: error.retryable, phase: error.phase,
      receipts: error.receipts.map(receipt => [receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted, receipt.error?.name]),
      dispatches: requests.length - before,
    };
  };
  const pairs = {};
  for (const detail of ["an ordinary detail", apiKey]) {
    const facts = [];
    payload = { status: 201, text: `{"id": 12, "note": "${detail}"` };
    facts.push(await outcome());
    payload = { status: 400, text: `{"errorLabel": "${detail}"` };
    facts.push(await outcome());
    payload = { status: 500, text: `<html>${detail}` };
    facts.push(await outcome());
    transportDetail = detail;
    facts.push(await outcome());
    transportDetail = undefined;
    pairs[detail] = facts;
  }
  assert.deepEqual(pairs[apiKey], pairs["an ordinary detail"]);
  assert.deepEqual(pairs[apiKey].map(fact => [fact.name, fact.status, fact.attempted, fact.mayHaveCommitted, fact.retryable, fact.receipts[0][0], fact.dispatches]), [
    ["PlakyDecodeError", 201, true, true, false, "ambiguous", 1],
    ["PlakyValidationError", 400, true, false, false, "failed", 1],
    ["PlakyServerError", 500, true, true, false, "ambiguous", 1],
    ["PlakyConnectionError", undefined, true, true, false, "ambiguous", 1],
  ]);
});

test("no generated mutation tool describes a retry", () => {
  for (const tool of selectTools("generated").filter(candidate => candidate.annotations.readOnlyHint !== true)) {
    assert.doesNotMatch(tool.description, /\bretry\b/i, tool.name);
  }
});
