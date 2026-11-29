// Coupled traces for the MutationReceipts model: redaction sits between a completed write and its receipt
// (createMutationAttempt boundText and structuredForMcp), so it must not change a target ID.
// The configured key is process-wide state in the SDK, which is why these traces have a file of their own.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { startPlakyHttpServer } from "../esm/server/index.js";

// A key made of digits is remembered and replaced by exact value. Its digits can occur inside an int64 ID.
const apiKey = "36854775";
const token = "formal-redaction-bearer-fixture-value";
const revision = "2026-07-28";

async function createItem(t, id, includeRaw) {
  const requests = [];
  const upstream = createServer((req, res) => {
    req.resume().on("end", () => {
      requests.push(req.method + " " + req.url);
      res.writeHead(201, { "content-type": "application/json" }).end(`{"id": ${id}, "title": "Fixture"}`);
    });
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const server = await startPlakyHttpServer({
    apiKey, authToken: token, mode: "generated", scopes: ["read", "write"], host: "127.0.0.1", port: 0,
    serverURL: `http://127.0.0.1:${upstream.address().port}`, responseMode: "json",
  });
  t.after(server.close);
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": revision,
    "io.modelcontextprotocol/clientInfo": { name: "formal-redaction", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": "plaky_create_item",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {}, includeRaw }, _meta } }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.deepEqual(requests, ["POST /v1/public/spaces/1/boards/2/items"]);
  if (process.env.FORMAL_REDACTION_SHOW) console.log("OBSERVED " + id + " includeRaw " + includeRaw + ": " + text);
  return JSON.parse(text).result;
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

const finding = "open finding: exact-value redaction replaces the configured key's digits inside a target ID";
for (const id of colliding) {
  for (const includeRaw of [false, true]) {
    test(`a created ID ${id} that contains the configured key's digits is reported exactly with includeRaw ${includeRaw}`,
      { timeout: 30_000, todo: finding }, async t => {
        assert.ok(id.includes(apiKey));
        exactlyReported(await createItem(t, id, includeRaw), id, id);
      });
  }
}
