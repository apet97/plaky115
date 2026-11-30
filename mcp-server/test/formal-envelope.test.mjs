// Coupled traces for the MutationReceipts model: the configured key is replaced by exact value in everything the
// server delivers, and the words of the result envelope are the server's own (MCP_ENVELOPE_NAMES and
// MCP_ENVELOPE_VALUES in serializeForMcp). A key that spells one of them must not change what a caller is told
// about a write (ConfirmedEffectReported, NoBlindRetryAfterDispatch).
// The configured key is process-wide state in the SDK, so every key gets a server process of its own.
// scripts/verify-formal.mjs binds the exact titles, and reports the traces marked todo as open findings.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { selectTools } from "../esm/server/modes.js";

const bin = fileURLToPath(new URL("../bin/mcp-server.js", import.meta.url));
const neutralKey = "formal-envelope-plaky-fixture-key";
const token = "formal-envelope-bearer-fixture-value-01";
const revision = "2026-07-28";
const marker = "[REDACTED_PLAKY_API_KEY]";
const board = { spaceId: 1, boardId: 2 };

// Plaky as a local fixture. Every name and value it supplies is shorter than a key the SDK remembers by exact
// value (eight characters), so each longer word a caller receives was written by this server.
function reply(method, path) {
  if (method === "GET") return { status: 200, text: `{"id": ${path.split("/").findLast(part => /^\d+$/.test(part))}, "title": "E", "name": "E", "fields": [], "groups": []}` };
  if (path.endsWith("/comments")) return { status: 200, text: '{"id": 9, "text": "x"}' };
  if (path.endsWith("/groups")) return { status: 201, text: '{"id": 8, "title": "G"}' };
  if (path.endsWith("/boards/3/items")) return { status: 400, text: '{"errorCode": 400, "errorLabel": "INVALID", "violations": [{"fieldName": "title", "message": "blank"}]}' };
  if (path.endsWith("/items/4/fields")) return { status: 422, text: '{"errorCode": 422, "errorLabel": "INVALID", "violations": [{"fieldName": "Est", "message": "number"}]}' };
  if (path.endsWith("/items/5/fields")) return { status: 429, text: '{"errorLabel": "RATE"}', headers: { "retry-after": "7" } };
  if (path.endsWith("/items/6/fields")) return { status: 202, text: "{}" };
  if (path.endsWith("/fields")) return { status: 200, text: "{}" };
  return { status: 201, text: '{"id": 12, "title": "F"}' };
}

// One server process under `apiKey`, and the same calls every time: completed, rejected, rate-limited, ambiguous
// and refused writes through the generated tools, then a plan, a preview, an execution and two stopped batches
// through the curated workflows. The child receives only fixture values.
async function observe(apiKey) {
  const writes = [];
  const upstream = createServer((req, res) => {
    req.resume().on("end", () => {
      const path = new URL(req.url, "http://upstream.test").pathname;
      if (req.method !== "GET") writes.push(req.method + " " + path);
      const { status, text, headers = {} } = reply(req.method, path);
      res.writeHead(status, { "content-type": "application/json", ...headers }).end(text);
    });
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  const child = spawn(process.execPath, [bin, "--transport", "http", "--port", "0", "--mode", "all",
    "--scope", "read", "--scope", "write", "--server-url", `http://127.0.0.1:${upstream.address().port}`], {
    env: { PLAKY115_API_KEY: apiKey, PLAKY115_MCP_HTTP_TOKEN: token }, stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    let stderr = "";
    const url = await new Promise((resolve, reject) => {
      child.stderr.setEncoding("utf8").on("data", chunk => {
        stderr += chunk;
        const started = /^(http:\/\/127\.0\.0\.1:\d+\/mcp) mode=all scopes=read,write$/m.exec(stderr);
        if (started) resolve(started[1]);
      });
      child.once("error", reject);
      child.once("exit", code => reject(new Error(`exited ${code}: ${stderr}`)));
    });
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": revision,
      "io.modelcontextprotocol/clientInfo": { name: "formal-envelope", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const call = async (name, args) => {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
          "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": name,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta } }),
      });
      const text = await response.text();
      assert.equal(response.status, 200, text);
      const { result } = JSON.parse(text);
      assert.ok(result, text);
      // The text block and the structured block are the same delivery.
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, name);
      return { name, isError: result.isError === true, structuredContent: result.structuredContent };
    };
    const update = itemId => ({ itemId, body: { Est: 1 } });
    const curated = (workflowId, input, dryRun) => call("plaky_execute_mutation_workflow", { workflowId, input, dryRun });
    const results = {
      created: await call("plaky_create_item", { ...board, body: {} }),
      createdRaw: await call("plaky_create_item", { ...board, body: {}, includeRaw: true }),
      commented: await call("plaky_create_item_comment", { ...board, itemId: 3, body: { text: "x" } }),
      grouped: await call("plaky_create_item_group", { ...board, body: { title: "G", color: "red" } }),
      rejected: await call("plaky_create_item", { spaceId: 1, boardId: 3, body: {} }),
      unprocessable: await call("plaky_update_item_fields", { ...board, itemId: 4, body: { Est: 1 } }),
      limited: await call("plaky_update_item_fields", { ...board, itemId: 5, body: { Est: 1 } }),
      ambiguous: await call("plaky_update_item_fields", { ...board, itemId: 6, body: { Est: 1 } }),
      refused: await call("plaky_update_item_field", { ...board, itemId: 3, itemFieldKey: "status", body: {} }),
      planned: await call("plaky_plan_mutation", { workflowId: "items.updateFields", input: { ...board, updates: [update("3")] } }),
      previewed: await curated("items.updateFields", { ...board, updates: [update("3")] }, true),
      updated: await curated("items.updateFields", { ...board, updates: [update("3")] }, false),
      createdCurated: await curated("items.create", { ...board, body: { title: "t" } }, false),
      stopped: await curated("items.bulkUpdate", { ...board, updates: [update("3"), update("4"), update("7")] }, false),
      stoppedLimited: await curated("items.bulkUpdate", { ...board, updates: [update("3"), update("5"), update("7")] }, false),
    };
    return { results, writes };
  } finally {
    child.kill();
    upstream.closeAllConnections();
    upstream.close();
  }
}

// Everything the server wrote except free text, which is redacted as text and may quote a key anywhere.
const freeText = new Set(["message", "note", "text", "title"]);
function facts(value, name = "") {
  if (Array.isArray(value)) return value.map(member => facts(member, name));
  if (value === null || typeof value !== "object") return freeText.has(name) ? "<text>" : value;
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, facts(member, key)]));
}

// Every property name and every string outside free text in the neutral results.
function words(value, name = "", found = new Set()) {
  if (typeof value === "string") { if (!freeText.has(name)) found.add(value); }
  else if (Array.isArray(value)) for (const member of value) words(member, name, found);
  else if (value !== null && typeof value === "object") for (const [key, member] of Object.entries(value)) { found.add(key); words(member, key, found); }
  return found;
}

let neutral;
const baseline = () => neutral ??= observe(neutralKey);

// The results under `key` for the calls whose facts differ from the neutral results.
async function changedBy(key) {
  const [{ results: expected, writes }, observed] = await Promise.all([baseline(), observe(key)]);
  assert.deepEqual(observed.writes, writes, key);
  return Object.keys(expected).filter(name => JSON.stringify(facts(observed.results[name])) !== JSON.stringify(facts(expected[name])));
}

async function each(keys, check, width = 4) {
  const pending = [...keys];
  await Promise.all(Array.from({ length: width }, async () => {
    for (let key = pending.shift(); key !== undefined; key = pending.shift()) await check(key);
  }));
}

// Constants of four kinds that text redaction ahead of serializeForMcp once replaced, each kind held by a trace of
// its own below: the SDK's and the server's receipt freezers, withAttemptDetails and the SDK's API problem.
const constants = {
  operation: ["createItem", "createItemComment", "createItemGroup", "updateItemField", "updateItemFields", "items.create", "items.updateFields"],
  targetIdName: ["itemCommentId", "itemGroupId"],
  errorName: ["PlakyPartialMutationError", "PlakyRateLimitError", "PlakyUnexpectedStatusError", "PlakyUnprocessableEntityError", "PlakyValidationError", "ZodError"],
  problemName: ["violations", "fieldName"],
};

const completedCreate = [{
  operation: "createItem", index: 0, status: "completed", attempted: true, mayHaveCommitted: false, phase: "completed",
  targetIds: { spaceId: "1", boardId: "2", itemId: "12" },
}];

test("a completed create under a configured key that spells an envelope word is delivered as completed with its ID and receipt", { timeout: 120_000 }, async () => {
  const createTool = selectTools("all").find(tool => tool.name === "plaky_create_item");
  const classification = error => [error.status, error.category, error.retryable, error.attempted, error.mayHaveCommitted, error.phase,
    error.receipts.map(receipt => [receipt.operation, receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.phase, receipt.targetIds])];
  await each([neutralKey, "receipts", "completed", "attempted", "targetIds", "mayHaveCommitted", "complete", "retryable", "ambiguous"], async key => {
    const { results, writes } = await observe(key);
    for (const result of [results.created, results.createdRaw]) {
      assert.equal(result.isError, false, key);
      assert.equal(result.structuredContent.id, 12, key);
      assert.deepEqual(result.structuredContent.receipts, completedCreate, key);
      assert.equal(createTool.outputSchema.safeParse(result.structuredContent).success, true, key);
    }
    assert.deepEqual(results.createdRaw.structuredContent.raw, { id: 12, title: "F" }, key);
    assert.deepEqual(results.commented.structuredContent.receipts.map(receipt => [receipt.status, receipt.targetIds]),
      [["completed", { spaceId: "1", boardId: "2", itemId: "3", itemCommentId: "9" }]], key);
    // A rejection stays definite, an unconfirmed outcome stays ambiguous, a refusal stays unattempted, and none
    // of them is marked retryable.
    assert.deepEqual(classification(results.rejected.structuredContent.error),
      [400, "api", false, true, false, "response", [["createItem", "failed", true, false, "response", { spaceId: "1", boardId: "3" }]]], key);
    assert.deepEqual(classification(results.ambiguous.structuredContent.error),
      [202, "api", false, true, true, "response", [["updateItemFields", "ambiguous", true, true, "response", { spaceId: "1", boardId: "2", itemId: "6" }]]], key);
    assert.deepEqual(classification(results.limited.structuredContent.error),
      [429, "api", false, true, true, "response", [["updateItemFields", "ambiguous", true, true, "response", { spaceId: "1", boardId: "2", itemId: "5" }]]], key);
    assert.deepEqual(classification(results.refused.structuredContent.error),
      [undefined, "validation", false, false, false, "preflight", [["updateItemField", "failed", false, false, "preflight", {}]]], key);
    assert.deepEqual(results.stopped.structuredContent.error.receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds.itemId]),
      [["completed", true, false, "3"], ["failed", true, false, "4"], ["planned", false, false, "7"]], key);
    // The key is one of the server's own words here, so no result may carry the marker in its place.
    assert.equal(JSON.stringify(facts(results)).includes(marker), false, key);
    // Fourteen writes: one for each single call that is not refused, and two for each stopped batch.
    assert.equal(writes.length, 14, key);
  });
});

test("no word the server writes into a write result changes that result when it is the configured key", { timeout: 240_000 }, async () => {
  const { results } = await baseline();
  // A key is remembered by exact value from eight characters on. Shorter words cannot be a remembered key.
  const candidates = [...words(Object.values(results).map(result => result.structuredContent))].filter(word => word.length >= 8).sort();
  const declared = Object.values(constants).flat();
  for (const word of declared) assert.ok(candidates.includes(word), word + " has a trace of its own and no result holds it");
  for (const word of ["receipts", "completed", "attempted", "targetIds", "mayHaveCommitted", "retryable", "ambiguous", "category",
    "operation", "preflight", "response", "validation", "workflowId", "writeCount", "requiredScopes", "destructive", "retryAfterMs"]) {
    assert.ok(candidates.includes(word), word + " is no longer in a result");
  }
  const changed = [];
  await each(candidates.filter(word => !declared.includes(word)), async word => {
    const calls = await changedBy(word);
    if (calls.length > 0) changed.push(word + " changes " + calls.join(", "));
  });
  assert.deepEqual(changed.sort(), []);
});

for (const [title, keys] of [
  ["a configured key equal to an operation ID leaves the operation named in a receipt", constants.operation],
  ["a configured key equal to a target ID property name leaves the target IDs of a receipt", constants.targetIdName],
  ["a configured key equal to an error class name leaves the error name", constants.errorName],
  ["a configured key equal to a property name of an API error leaves its bounded violations", constants.problemName],
]) {
  test(title, { timeout: 120_000 }, async () => {
    const changed = [];
    await each(keys, async key => {
      const calls = await changedBy(key);
      if (calls.length > 0) changed.push(key + " changes " + calls.join(", "));
    });
    assert.deepEqual(changed.sort(), []);
  });
}
