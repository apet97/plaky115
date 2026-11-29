// A JSON-RPC argument can carry an unpaired surrogate as an escape ("\ud800"). No surface may send it on:
// the SDK would write the escape, another encoder U+FFFD, and the stored text would depend on the sender.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { startPlakyHttpServer } from "../esm/server/index.js";

const apiKey = "malformed-strings-plaky-fixture-key";
const token = "malformed-strings-bearer-fixture-value";
const revision = "2026-07-28";
const lone = "a\ud800b";
const item = { spaceId: "1", boardId: "2", itemId: "3" };
const board = { spaceId: "1", boardId: "2" };

async function fixture(t) {
  const requests = [];
  const upstream = createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk)).on("end", () => {
      requests.push(`${req.method} ${req.url} ${Buffer.concat(chunks).toString()}`.trimEnd());
      // Creating a comment answers 200; the other creations answer 201.
      res.writeHead(req.method === "POST" && !req.url.endsWith("/comments") ? 201 : 200, { "content-type": "application/json" })
        .end(JSON.stringify({ id: 7, title: "Entity", name: "Entity", fields: [], groups: [] }));
    });
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const server = await startPlakyHttpServer({
    apiKey, authToken: token, mode: "all", scopes: ["read", "write"], responseMode: "json",
    serverURL: `http://127.0.0.1:${upstream.address().port}`, host: "127.0.0.1", port: 0,
  });
  t.after(server.close);
  const call = async (name, args) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: {
      "io.modelcontextprotocol/protocolVersion": revision,
      "io.modelcontextprotocol/clientInfo": { name: "malformed-strings", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    } } });
    const response = await fetch(server.url, { method: "POST", body, headers: {
      authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": name,
    } });
    assert.equal(response.status, 200, name);
    return { body, result: (await response.json()).result };
  };
  return { requests, call };
}

function refusedInPreflight(result, label) {
  assert.equal(result.isError, true, label);
  const { error } = result.structuredContent;
  assert.match(error.message, /unpaired surrogate/, label);
  assert.ok(!JSON.stringify(result).includes("\\ud800"), label);
  assert.deepEqual([error.attempted, error.mayHaveCommitted, error.phase], [false, false, "preflight"], label);
  assert.ok(error.receipts.length > 0, label);
  for (const receipt of error.receipts) {
    assert.deepEqual([receipt.status, receipt.attempted, receipt.mayHaveCommitted], ["failed", false, false], label);
  }
}

const rawCalls = text => [
  ["plaky_update_item_field", { ...item, itemFieldKey: "text-1", body: { value: text } }],
  ["plaky_update_item_fields", { ...item, body: { "text-1": { nested: [text] } } }],
  ["plaky_update_item_fields", { ...item, body: { [text]: "value" } }],
  ["plaky_create_item", { ...board, body: { title: text } }],
  ["plaky_create_item_group", { ...board, body: { title: text, color: "#112233" } }],
  ["plaky_update_item_group", { ...board, itemGroupId: "4", body: { title: text, color: "#112233", ranking: "a" } }],
  ["plaky_create_item_comment", { ...item, body: { text } }],
  ["plaky_update_item_file", { ...item, itemFileId: "6", body: { name: `${text}.txt` } }],
  ["plaky_update_item_file", { ...item, itemFileId: "6", body: { name: "a.txt", description: text } }],
  ["plaky_upload_item_file", { ...item, fileName: `${text}.txt`, fileBase64: "eA==" }],
];

const workflows = text => [
  ["items.create", { ...board, body: { title: text } }],
  ["items.create", { ...board, body: { title: "t", fields: { [text]: "value" } } }],
  ["items.updateFields", { ...board, updates: [{ itemId: "3", body: { "text-1": text } }] }],
  ["items.bulkUpdate", { ...board, updates: [{ itemId: "3", body: { "text-1": "fine" } }, { itemId: "4", body: { "text-1": text } }] }],
  ["comments.add", { ...item, text }],
  ["itemGroups.create", { ...board, body: { title: text, color: "#112233" } }],
  ["itemGroups.update", { ...board, itemGroupId: "4", body: { title: text, color: "#112233", ranking: "a" } }],
  ["itemFiles.update", { ...item, itemFileId: "6", body: { name: `${text}.txt` } }],
  ["itemFiles.update", { ...item, itemFileId: "6", body: { name: "a.txt", description: text } }],
  ["itemFiles.upload", { ...item, fileName: `${text}.txt`, fileBase64: "eA==" }],
];

test("a raw tool given an unpaired surrogate is refused in preflight with no upstream request", async t => {
  const { requests, call } = await fixture(t);
  for (const [name, args] of rawCalls(lone)) {
    const label = `${name} ${Object.keys(args.body ?? args).join(",")}`;
    const { body, result } = await call(name, args);
    assert.ok(body.includes("a\\ud800b") && body.isWellFormed(), label);
    refusedInPreflight(result, label);
  }
  // A path segment was already refused: encodeURIComponent throws on the surrogate.
  const { error } = (await call("plaky_update_item_field", { ...item, itemFieldKey: lone, body: { value: 1 } })).result.structuredContent;
  assert.deepEqual([error.attempted, error.phase, error.receipts.map(receipt => receipt.attempted)], [false, "preflight", [false]]);
  const read = (await call("plaky_list_users", { emails: [lone] })).result;
  assert.equal(read.isError, true);
  assert.match(JSON.stringify(read), /unpaired surrogate/);
  assert.deepEqual(requests, []);
});

test("a curated mutation workflow given an unpaired surrogate is refused in preflight and never planned", async t => {
  const { requests, call } = await fixture(t);
  for (const [workflowId, input] of workflows(lone)) {
    const plan = (await call("plaky_plan_mutation", { workflowId, input })).result;
    assert.equal(plan.isError, true, workflowId);
    assert.equal(plan.structuredContent?.input, undefined, workflowId);
    assert.equal(plan.structuredContent?.writeCount, undefined, workflowId);
    assert.match(JSON.stringify(plan), /unpaired surrogate/, workflowId);
    assert.ok(!JSON.stringify(plan).includes("\\ud800"), workflowId);
    for (const dryRun of [true, false]) {
      refusedInPreflight((await call("plaky_execute_mutation_workflow", { workflowId, input, dryRun })).result, `${workflowId} dryRun=${dryRun}`);
    }
  }
  assert.deepEqual(requests, []);
});

test("well-formed text with astral characters and U+FFFD is planned and sent as written", async t => {
  const { requests, call } = await fixture(t);
  const text = "ok \u{1f600} �";
  const raw = (await call("plaky_create_item_group", { ...board, body: { title: text, color: "#112233" } })).result;
  assert.equal(raw.structuredContent.receipts[0].status, "completed");
  const input = { ...item, text };
  const plan = (await call("plaky_plan_mutation", { workflowId: "comments.add", input })).result;
  assert.equal(plan.structuredContent.input.text, text);
  const executed = (await call("plaky_execute_mutation_workflow", { workflowId: "comments.add", input: plan.structuredContent.input, dryRun: false })).result;
  assert.equal(executed.structuredContent.receipts?.[0].status, "completed", JSON.stringify(executed).slice(0, 600));
  assert.deepEqual(requests.filter(line => !line.startsWith("GET")), [
    `POST /v1/public/spaces/1/boards/2/item-groups ${JSON.stringify({ title: text, color: "#112233" })}`,
    `POST /v1/public/spaces/1/boards/2/items/3/comments ${JSON.stringify({ text })}`,
  ]);
});
