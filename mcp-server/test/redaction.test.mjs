import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { buildServer } from "../esm/server/index.js";
import * as compaction from "../esm/runtime/compaction.js";

const { MAX_MCP_RAW_BYTES, MAX_MCP_STRUCTURED_BYTES, MCP_ENVELOPE_NAMES, MCP_ENVELOPE_VALUES, McpResponseLimitError, serializeForMcp, structuredForMcp } = compaction;

const MARKER = "[REDACTED_PLAKY_API_KEY]";
const apiKey = ["opaque", "mcp", "credential", "0123456789abcdef"].join("-");
const digitsKey = "444477777";
const createdId = 914444777773;

let upstream;
let serverURL;
let mode = "json";
let created = {};
let posts = 0;
let postStatus = 201;
let patches = 0;

before(async () => {
  upstream = createServer((req, res) => {
    const key = String(req.headers["x-api-key"]);
    if (req.method === "POST") {
      posts++;
      req.resume().on("end", () => {
        res.writeHead(postStatus, { "content-type": "application/json" });
        res.end(JSON.stringify(postStatus === 201 ? created : { errorCode: 1, errorLabel: "INTERNAL", message: "The server failed.", status: postStatus }));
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

// Each of these equals, or occurs inside, a word the server itself writes in
// every result. They run last: a configured key is remembered for the life of
// the process.
const envelopeKeys = [
  "receipts", "completed", "attempted", "preflight", "mayHaveCommitted", "targetIds",
  "ambiguous", "response", "validation", "Committed", "targetId",
];

function toolNamed(name, toolMode) {
  return buildServer({ apiKey, serverURL, mode: toolMode, scopes: ["read", "write", "destructive"] }).tools.find((tool) => tool.name === name);
}

function assertEnvelopeNames(record, label) {
  for (const name of Object.keys(record)) assert.ok(MCP_ENVELOPE_NAMES.has(name), `${label}: ${name} is not in the envelope vocabulary`);
}

test("the outcome of a write stays readable when the configured key is a word of the result envelope", async () => {
  const createItem = toolNamed("plaky_create_item", "generated");
  const executeWorkflow = toolNamed("plaky_execute_mutation_workflow", "curated");
  const targets = { spaceId: "1", boardId: "2" };
  for (const key of envelopeKeys) {
    const options = { apiKey: key, scopes: ["read", "write"] };
    const create = (args = {}) => callTool(options, "plaky_create_item", { spaceId: 1, boardId: 2, body: { title: "Report" }, ...args });
    const text = (result) => `${key}: ${JSON.stringify(result.structuredContent)}`;
    mode = "entity";
    posts = 0;
    patches = 0;

    // A write that completed. The upstream repeats the key in free text and as a whole value.
    postStatus = 201;
    created = { id: createdId, title: `Report for ${key}`, group: key };
    const completed = await create();
    assert.equal(posts, 1, key);
    assert.notEqual(completed.isError, true, text(completed));
    assert.equal(createItem.outputSchema.safeParse(completed.structuredContent).success, true, text(completed));
    assert.deepEqual(completed.structuredContent, {
      id: createdId,
      title: `Report for ${MARKER}`,
      group: MCP_ENVELOPE_VALUES.has(key) ? key : MARKER,
      receipts: [{
        operation: "createItem", index: 0, status: "completed", attempted: true, mayHaveCommitted: false, phase: "completed",
        targetIds: { ...targets, itemId: String(createdId) },
      }],
    });
    assert.deepEqual(JSON.parse(completed.content[0].text), completed.structuredContent);
    assertEnvelopeNames(completed.structuredContent.receipts[0], key);

    // A call refused before any request.
    const refused = await create({ spaceId: -1 });
    assert.equal(posts, 1, key);
    assert.equal(refused.isError, true, text(refused));
    const { message: refusedMessage, ...refusal } = refused.structuredContent.error;
    assert.equal(typeof refusedMessage, "string", text(refused));
    assert.deepEqual(refusal, {
      category: "validation", name: "ZodError", retryable: false, attempted: false, mayHaveCommitted: false, phase: "preflight",
      receipts: [{ operation: "createItem", index: 0, status: "failed", attempted: false, mayHaveCommitted: false, phase: "preflight", targetIds: {} }],
    }, key);
    assert.deepEqual(JSON.parse(refused.content[0].text), refused.structuredContent);
    assertEnvelopeNames(refused.structuredContent, key);
    assertEnvelopeNames(refused.structuredContent.error, key);

    // A write the server may or may not have applied.
    postStatus = 500;
    const unknown = await create();
    assert.equal(posts, 2, key);
    assert.equal(unknown.isError, true, text(unknown));
    const { error } = unknown.structuredContent;
    assert.deepEqual(
      [error.category, error.status, error.attempted, error.mayHaveCommitted, error.phase],
      ["api", 500, true, true, "response"], text(unknown));
    const [{ error: summary, ...receipt }, ...others] = error.receipts;
    assert.deepEqual(others, [], key);
    assert.deepEqual(receipt, {
      operation: "createItem", index: 0, status: "ambiguous", attempted: true, mayHaveCommitted: true, phase: "response", targetIds: targets,
    }, key);
    assertEnvelopeNames(error, key);
    assertEnvelopeNames(error.receipts[0], key);
    assertEnvelopeNames(summary, key);

    // A curated workflow that completed.
    const executed = await callTool({ ...options, mode: "curated" }, "plaky_execute_mutation_workflow", {
      workflowId: "items.updateFields", dryRun: false,
      input: { spaceId: 1, boardId: 2, updates: [{ itemId: "7", body: { Estimate: 3 } }] },
    });
    assert.equal(patches, 1, key);
    assert.notEqual(executed.isError, true, text(executed));
    assert.equal(executeWorkflow.outputSchema.safeParse(executed.structuredContent).success, true, text(executed));
    const { result: _result, ...workflow } = executed.structuredContent;
    assert.deepEqual(workflow, {
      workflowId: "items.updateFields",
      status: "completed",
      targetIds: targets,
      receipts: [{
        operation: "items.updateFields", index: 0, status: "completed", attempted: true, mayHaveCommitted: false, phase: "completed",
        targetIds: { ...targets, itemId: "7" },
      }],
    }, text(executed));
    assertEnvelopeNames(executed.structuredContent, key);
  }
  postStatus = 201;
});

test("only an exact envelope word is exempt: free text, other positions and an ID equal to the key are still redacted", () => {
  // The loop above configured each of these keys.
  assert.deepEqual(
    structuredForMcp({ receipts: "receipts", note: "see receipts below", list: ["receipts", "completed"], completed: "completed" }),
    { receipts: MARKER, note: `see ${MARKER} below`, list: [MARKER, "completed"], [MARKER]: "completed" },
  );
  assert.deepEqual(structuredForMcp({ mayHaveCommitted: true, mayHaveCommittedTwice: "Committed", wasCommitted: "mayHaveCommitted" }),
    { mayHaveCommitted: true, [`${MARKER}Twice`]: MARKER, [`was${MARKER}`]: MARKER });
  assert.deepEqual(structuredForMcp({ status: "completed.", phase: " preflight" }), { status: `${MARKER}.`, phase: ` ${MARKER}` });
  assert.deepEqual(structuredForMcp({ id: Number(digitsKey), targetIds: { itemId: digitsKey } }), { id: MARKER, targetIds: { itemId: MARKER } });
});

test("the envelope vocabulary holds every property name and enum value the tool output schemas declare", () => {
  const names = new Set();
  const values = new Set();
  const collect = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(collect);
    for (const name of Object.keys(node.properties ?? {})) names.add(name);
    for (const value of [...(node.enum ?? []), node.const]) if (typeof value === "string") values.add(value);
    Object.values(node).forEach(collect);
  };
  const tools = new Map();
  for (const toolMode of ["curated", "generated", "all"]) {
    for (const tool of buildServer({ apiKey, serverURL, mode: toolMode, scopes: ["read", "write", "destructive"] }).tools) tools.set(tool.name, tool);
  }
  assert.ok(tools.size >= 41, String(tools.size));
  for (const tool of tools.values()) {
    assert.notEqual(tool.outputSchema, undefined, tool.name);
    collect(z.toJSONSchema(tool.outputSchema, { io: "output", unrepresentable: "any" }));
  }
  assert.ok(names.has("receipts") && names.has("rawOmitted") && values.has("items.updateFields"), "the schema walk found nothing");
  assert.deepEqual([...names].filter((name) => !MCP_ENVELOPE_NAMES.has(name)), []);
  assert.deepEqual([...values].filter((value) => !MCP_ENVELOPE_VALUES.has(value)), []);
});
