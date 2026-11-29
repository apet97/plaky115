import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { buildServer } from "../esm/server/index.js";
import { MAX_MCP_RAW_BYTES, MAX_MCP_STRUCTURED_BYTES, McpResponseLimitError, serializeForMcp, structuredForMcp } from "../esm/runtime/compaction.js";

const MARKER = "[REDACTED_PLAKY_API_KEY]";
const apiKey = ["opaque", "mcp", "credential", "0123456789abcdef"].join("-");
const digitsKey = "444477777";
const createdId = 914444777773;

let upstream;
let serverURL;
let mode = "json";
let created = {};
let posts = 0;
let patches = 0;

before(async () => {
  upstream = createServer((req, res) => {
    const key = String(req.headers["x-api-key"]);
    if (req.method === "POST") {
      posts++;
      req.resume().on("end", () => {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify(created));
      });
    } else if (mode === "entity") {
      if (req.method !== "GET") patches++;
      const id = new URL(req.url, "http://127.0.0.1").pathname.split("/").findLast((part) => /^\d+$/.test(part));
      req.resume().on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: Number(id), title: "Entity" }));
      });
    } else if (mode === "json") {
      res.writeHead(404, { "content-type": "application/json", "x-request-id": `req-${key}` });
      res.end(JSON.stringify({ errorCode: key, errorLabel: "SPACE_NOT_FOUND", message: `No space for key ${key}.`, status: 404 }));
    } else if (mode === "text") {
      res.writeHead(403, { "content-type": "text/plain", "x-request-id": key });
      res.end(`upstream proxy rejected credential ${key}`);
    } else if (mode === "not-json") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${key} is not JSON`);
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 1, title: `Space ${key}`, description: key }));
    }
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  serverURL = `http://127.0.0.1:${upstream.address().port}`;
});

after(async () => {
  await new Promise((resolve) => upstream.close(resolve));
});

async function callTool(options, name, args) {
  const { server } = buildServer({ serverURL, mode: "generated", ...options });
  const client = new Client({ name: "plaky115-redaction-test", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => server, { transport: serverTransport, legacy: "reject" });
  await client.connect(clientTransport);
  try {
    return await client.callTool({ name, arguments: args });
  } finally {
    await client.close();
    await handle.close();
  }
}

function callGetSpace(reflection) {
  mode = reflection;
  return callTool({ apiKey, scopes: ["read"] }, "plaky_get_space", { spaceId: 1 });
}

function callCreateItem(item, extra = {}) {
  created = item;
  return callTool({ apiKey: digitsKey, scopes: ["read", "write"] }, "plaky_create_item",
    { spaceId: 1, boardId: 2, body: { title: "Report" }, ...extra });
}

test("a raw tool error never returns the configured key the upstream reflected", async () => {
  for (const reflection of ["json", "text", "not-json"]) {
    const result = await callGetSpace(reflection);
    assert.equal(result.isError, true, reflection);
    const returned = JSON.stringify(result);
    assert.ok(!returned.includes(apiKey), `${reflection}: ${returned.replaceAll(apiKey, "<KEY>")}`);
    assert.ok(!returned.includes(apiKey.slice(0, 10)), `${reflection}: ${returned}`);
    if (reflection === "json") {
      assert.equal(result.structuredContent.error.message, `No space for key ${MARKER}.`);
      assert.equal(result.structuredContent.error.requestId, `req-${MARKER}`);
      assert.equal(result.structuredContent.error.code, MARKER);
    }
    if (reflection === "text") {
      assert.equal(result.structuredContent.error.message, `upstream proxy rejected credential ${MARKER}`);
      assert.equal(result.structuredContent.error.requestId, MARKER);
    }
  }
});

test("a raw tool result never returns the configured key the upstream reflected", async () => {
  const result = await callGetSpace("data");
  assert.notEqual(result.isError, true);
  const returned = JSON.stringify(result);
  assert.ok(!returned.includes(apiKey), returned.replaceAll(apiKey, "<KEY>"));
  assert.equal(result.structuredContent.title, `Space ${MARKER}`);
});

test("a completed raw create keeps its receipt and exact ID when a digits-only key occurs inside the ID", async () => {
  posts = 0;
  const result = await callCreateItem({ id: createdId, title: `Report for ${digitsKey}` });
  assert.equal(posts, 1);
  assert.notEqual(result.isError, true, JSON.stringify(result.structuredContent));
  assert.equal(result.structuredContent.id, createdId);
  assert.equal(result.structuredContent.title, `Report for ${MARKER}`);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  const [receipt, ...rest] = result.structuredContent.receipts;
  assert.deepEqual(rest, []);
  assert.deepEqual(
    { status: receipt.status, attempted: receipt.attempted, mayHaveCommitted: receipt.mayHaveCommitted, phase: receipt.phase },
    { status: "completed", attempted: true, mayHaveCommitted: false, phase: "completed" },
  );
  assert.deepEqual(receipt.targetIds, { spaceId: "1", boardId: "2", itemId: String(createdId) });
});

test("a curated plan and its receipts keep an exact ID that contains a digits-only key", async () => {
  mode = "entity";
  patches = 0;
  const curated = { apiKey: digitsKey, mode: "curated", scopes: ["read", "write"] };
  const input = (body) => ({ spaceId: 1, boardId: 2, updates: [{ itemId: String(createdId), body }] });
  const workflow = (name, body, extra = {}) =>
    callTool(curated, name, { workflowId: "items.updateFields", input: input(body), ...extra });

  const plan = await workflow("plaky_plan_mutation", { Estimate: createdId });
  assert.notEqual(plan.isError, true, JSON.stringify(plan.structuredContent));
  assert.deepEqual(plan.structuredContent.input.updates, [{ itemId: String(createdId), body: { Estimate: createdId } }]);

  for (const body of [{ Notes: `uses ${digitsKey}` }, { Estimate: Number(digitsKey) }, { [`k${digitsKey}`]: 1 }]) {
    const refused = await workflow("plaky_plan_mutation", body);
    assert.equal(refused.isError, true, JSON.stringify(body));
    assert.equal(refused.structuredContent.error.message, "Cannot return the exact plan input because it contains a credential.");
  }
  assert.equal(patches, 0);

  const executed = await workflow("plaky_execute_mutation_workflow", { Estimate: createdId }, { dryRun: false });
  assert.notEqual(executed.isError, true, JSON.stringify(executed.structuredContent));
  assert.equal(patches, 1);
  assert.deepEqual(executed.structuredContent.receipts.map((receipt) => [receipt.status, receipt.targetIds]),
    [["completed", { spaceId: "1", boardId: "2", itemId: String(createdId) }]]);
});

test("the includeRaw bound still applies when the raw payload is redacted", async () => {
  const small = await callCreateItem({ id: createdId, title: "Report", description: `uses ${digitsKey}` }, { includeRaw: true });
  assert.notEqual(small.isError, true, JSON.stringify(small.structuredContent));
  assert.deepEqual(small.structuredContent.raw, { id: createdId, title: "Report", description: `uses ${MARKER}` });

  const large = await callCreateItem({ id: createdId, title: "Report", description: `${digitsKey} `.repeat(MAX_MCP_RAW_BYTES / 10) }, { includeRaw: true });
  assert.notEqual(large.isError, true, JSON.stringify(large.structuredContent));
  assert.equal(large.structuredContent.id, createdId);
  assert.equal(large.structuredContent.rawOmitted, true);
  assert.equal("raw" in large.structuredContent, false);
  assert.ok(!JSON.stringify(large).includes(`${digitsKey} `));
});

test("the structured size limit is measured on the redacted output", async () => {
  await callCreateItem({ id: createdId });
  const ids = Array.from({ length: 1_000 }, (_, index) => createdId + index);
  assert.deepEqual(structuredForMcp({ ids, exact: String(createdId) }), { ids, exact: String(createdId) });
  assert.equal(serializeForMcp({ id: createdId }), `{"id":${createdId}}`);
  assert.deepEqual(structuredForMcp({ id: Number(digitsKey), [digitsKey]: digitsKey }), { id: MARKER, [MARKER]: MARKER });

  const leaves = Math.ceil(MAX_MCP_STRUCTURED_BYTES / (MARKER.length + 3));
  const growsPastLimit = { values: Array.from({ length: leaves }, () => digitsKey) };
  assert.ok(Buffer.byteLength(JSON.stringify(growsPastLimit)) < MAX_MCP_STRUCTURED_BYTES);
  assert.throws(() => structuredForMcp(growsPastLimit), McpResponseLimitError);
  assert.throws(() => serializeForMcp(growsPastLimit), McpResponseLimitError);
  const fits = { values: growsPastLimit.values.slice(0, leaves / 2) };
  assert.equal(structuredForMcp(fits).values.every((value) => value === MARKER), true);
});
