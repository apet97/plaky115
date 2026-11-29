// Coupled traces for the MutationReceipts model: redaction sits between a completed write and its receipt
// (freezeReceipt in createMutationAttempt, serializeForMcp, and the plan comparison in previewMutation), so it
// must not change a target ID that merely contains the digits of the configured key (ConfirmedEffectReported).
// The configured key is process-wide state in the SDK, which is why these traces have a file of their own.
// scripts/verify-formal.mjs binds these exact titles.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { startPlakyHttpServer } from "../esm/server/index.js";

// A key made of digits is remembered and replaced by exact value. Its digits can occur inside an int64 ID.
const apiKey = "36854775";
const marker = "[REDACTED_PLAKY_API_KEY]";
const token = "formal-redaction-bearer-fixture-value";
const revision = "2026-07-28";

// MCP over loopback HTTP in front of a local fixture that answers every request with `reply`.
async function serve(t, mode, reply) {
  const requests = [];
  const upstream = createServer((req, res) => {
    req.resume().on("end", () => {
      requests.push(req.method + " " + req.url);
      const { status, text } = reply(req);
      res.writeHead(status, { "content-type": "application/json" }).end(text);
    });
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const server = await startPlakyHttpServer({
    apiKey, authToken: token, mode, scopes: ["read", "write"], host: "127.0.0.1", port: 0,
    serverURL: `http://127.0.0.1:${upstream.address().port}`, responseMode: "json",
  });
  t.after(server.close);
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": revision,
    "io.modelcontextprotocol/clientInfo": { name: "formal-redaction", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  async function call(name, args) {
    const response = await fetch(server.url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": name,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta } }),
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    if (process.env.FORMAL_REDACTION_SHOW) console.log("OBSERVED " + name + " " + JSON.stringify(args) + ": " + text);
    return JSON.parse(text).result;
  }
  return { requests, call };
}

async function createItem(t, id, includeRaw) {
  const { requests, call } = await serve(t, "generated", () => ({ status: 201, text: `{"id": ${id}, "title": "Fixture"}` }));
  const result = await call("plaky_create_item", { spaceId: 1, boardId: 2, body: {}, includeRaw });
  assert.deepEqual(requests, ["POST /v1/public/spaces/1/boards/2/items"]);
  return result;
}

// What a caller of one completed create must be told: a result, and a completed receipt with the created ID.
function exactlyReported(result, id, label) {
  const receipts = result.structuredContent.receipts ?? result.structuredContent.error?.receipts;
  assert.deepEqual(receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]),
    [["completed", true, false, { spaceId: "1", boardId: "2", itemId: String(id) }]], label);
  assert.notEqual(result.isError, true, label);
  assert.equal(String(result.structuredContent.id), String(id), label);
}

// A JSON number that JavaScript holds exactly, and one beyond it that the SDK decodes as a decimal string.
const unrelated = ["1200000007", "9223372000000000807"];
const colliding = ["1368547750", "9223372036854775807"];

test("a completed create under a digits-only configured key reports an unrelated created ID exactly", { timeout: 30_000 }, async t => {
  for (const id of unrelated) {
    for (const includeRaw of [false, true]) exactlyReported(await createItem(t, id, includeRaw), id, id + " includeRaw " + includeRaw);
  }
});

// The counterexamples of the finding closed by the structure-safe redaction: each was reported with a damaged ID.
for (const id of colliding) {
  for (const includeRaw of [false, true]) {
    test(`a created ID ${id} that contains the configured key's digits is reported exactly with includeRaw ${includeRaw}`,
      { timeout: 30_000 }, async t => {
        assert.ok(id.includes(apiKey));
        const result = await createItem(t, id, includeRaw);
        exactlyReported(result, id, id);
        if (includeRaw) assert.equal(String(result.structuredContent.raw.id), id);
        assert.equal(JSON.stringify(result).includes(marker), false);
      });
  }
}

test("a curated update of an item whose ID contains the configured key's digits is planned and reported exactly", { timeout: 30_000 }, async t => {
  const { requests, call } = await serve(t, "curated", req => {
    const id = new URL(req.url, "http://upstream.test").pathname.split("/").findLast(part => /^\d+$/.test(part));
    return { status: 200, text: `{"id": ${id}, "title": "Entity", "name": "Entity", "fields": [], "groups": []}` };
  });
  for (const id of colliding) {
    const input = { spaceId: 1, boardId: 2, updates: [{ itemId: id, body: { Estimate: 1 } }] };
    const writes = () => requests.filter(line => !line.startsWith("GET "));
    const before = writes().length;
    const plan = await call("plaky_plan_mutation", { workflowId: "items.updateFields", input });
    assert.notEqual(plan.isError, true, JSON.stringify(plan.structuredContent));
    assert.equal(plan.structuredContent.input.updates[0].itemId, id);
    assert.equal(writes().length, before, id);

    const executed = await call("plaky_execute_mutation_workflow", { workflowId: "items.updateFields", input: plan.structuredContent.input, dryRun: false });
    assert.notEqual(executed.isError, true, JSON.stringify(executed.structuredContent));
    assert.deepEqual(executed.structuredContent.receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]),
      [["completed", true, false, { spaceId: "1", boardId: "2", itemId: id }]], id);
    assert.deepEqual(writes().slice(before), [`PATCH /v1/public/spaces/1/boards/2/items/${id}/fields`], id);
  }
});

// The stated limit of the property above: an ID that is the key, digit for digit, is withheld like the key itself.
test("a created ID equal to a digits-only configured key is delivered as the redaction marker on a completed receipt", { timeout: 30_000 }, async t => {
  for (const includeRaw of [false, true]) {
    const result = await createItem(t, apiKey, includeRaw);
    assert.notEqual(result.isError, true);
    const { receipts, id, raw } = result.structuredContent;
    assert.deepEqual(receipts.map(receipt => [receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]),
      [["completed", "completed", true, false, { spaceId: "1", boardId: "2", itemId: marker }]]);
    assert.deepEqual([id, raw?.id], [marker, includeRaw ? marker : undefined]);
    const text = JSON.stringify(result);
    assert.equal(text.includes(apiKey), false);
    assert.doesNotMatch(text, /retryable/);
  }

  // A curated plan would have to show that ID, so the plan and the preview are refused and nothing is written.
  const { requests, call } = await serve(t, "curated", req => {
    const id = new URL(req.url, "http://upstream.test").pathname.split("/").findLast(part => /^\d+$/.test(part));
    return { status: 200, text: `{"id": ${id}, "title": "Entity", "name": "Entity", "fields": [], "groups": []}` };
  });
  const writes = () => requests.filter(line => !line.startsWith("GET "));
  const input = { spaceId: 1, boardId: 2, updates: [{ itemId: apiKey, body: { Estimate: 1 } }] };
  for (const [name, extra] of [["plaky_plan_mutation", {}], ["plaky_execute_mutation_workflow", { dryRun: true }]]) {
    const result = await call(name, { workflowId: "items.updateFields", input, ...extra });
    assert.equal(result.isError, true, name + ": " + JSON.stringify(result.structuredContent));
    assert.equal(JSON.stringify(result).includes(apiKey), false, name);
    assert.deepEqual(writes(), [], name);
  }
  // An explicit execution writes to the item named, once, and reports it completed under the marker.
  const executed = await call("plaky_execute_mutation_workflow", { workflowId: "items.updateFields", input, dryRun: false });
  assert.notEqual(executed.isError, true, JSON.stringify(executed.structuredContent));
  assert.deepEqual(executed.structuredContent.receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]),
    [["completed", true, false, { spaceId: "1", boardId: "2", itemId: marker }]]);
  assert.equal(JSON.stringify(executed).includes(apiKey), false);
  assert.deepEqual(writes(), [`PATCH /v1/public/spaces/1/boards/2/items/${apiKey}/fields`]);
});
