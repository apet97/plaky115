import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import * as sdk from "plaky115";
import metadata from "../../openapi/plaky115-operation-metadata.json" with { type: "json" };
import { McpMutationAttemptError } from "../esm/runtime/attempts.js";
import { UsageError } from "../esm/server/modes.js";
import { buildServer, toToolErrorResponse } from "../esm/server/index.js";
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
let failPatchesAfter = Infinity;
let postErrorCode = 1;

before(async () => {
  upstream = createServer((req, res) => {
    const key = String(req.headers["x-api-key"]);
    if (req.method === "POST") {
      posts++;
      req.resume().on("end", () => {
        res.writeHead(postStatus, { "content-type": "application/json" });
        res.end(JSON.stringify(postStatus < 300 ? created : { errorCode: postErrorCode, errorLabel: "INTERNAL", message: "The server failed.", status: postStatus }));
      });
    } else if (mode === "entity") {
      if (req.method !== "GET") patches++;
      const id = new URL(req.url, "http://127.0.0.1").pathname.split("/").findLast((part) => /^\d+$/.test(part));
      const rejected = req.method !== "GET" && patches > failPatchesAfter;
      req.resume().on("end", () => {
        res.writeHead(rejected ? 400 : 200, { "content-type": "application/json" });
        res.end(JSON.stringify(rejected
          ? { errorCode: 2, errorLabel: "INVALID_ARGUMENT", message: "The update was rejected.", status: 400 }
          : { id: Number(id), title: "Entity" }));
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

test("an input refusal that names the configured key redacts it before it is cut to length", async () => {
  mode = "data";
  for (const padding of [0, 60, 100, 108, 112, 118, 121]) {
    const name = "p".repeat(padding) + apiKey;
    for (const [tool, args] of [
      ["plaky_get_space", { spaceId: 1, [name]: 1 }],
      ["plaky_create_item", { spaceId: 1, boardId: 2, body: {}, [name]: 1 }],
      ["plaky_create_item", { spaceId: 1, boardId: 2, body: { [name]: 1e21 } }],
      ["plaky_create_item", { spaceId: 1, boardId: 2, body: { fields: { [name]: { deep: 1e21 } } } }],
    ]) {
      const result = await callTool({ apiKey, scopes: ["read", "write"] }, tool, args);
      const returned = JSON.stringify(result);
      assert.equal(result.isError, true, returned);
      for (let length = 8; length <= apiKey.length; length++) {
        assert.ok(!returned.includes(apiKey.slice(0, length)), `${tool} with the key after ${padding} characters returns its first ${length}`);
      }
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

// Words the server writes as constants of its own code: an operation ID, a
// target-ID property name and an error class name. `itemId` is shorter than the
// 8 characters a configured key is tracked from, and no result carries a tool
// name as a whole token, so those two keys can damage nothing.
const constantKeys = [
  "createItem", "commentId", "itemId", "MutationError", "plaky_create_item",
  "createItemComment", "itemCommentId", "items.updateFields", "comments.add", "ZodError", "PlakyPartialMutationError", "PlakyServerError",
  "UploadValidationError", "invalid-media-type", "contentType", "McpResponseLimitError", "response-too-large",
];

// One of each outcome a write can have, with nothing of the key in what the API answers.
async function writeOutcomes(key) {
  const generated = { apiKey: key, scopes: ["read", "write"] };
  const curated = { ...generated, mode: "curated" };
  const board = { spaceId: 1, boardId: 2 };
  const item = { id: createdId, title: "Report" };
  const execute = (workflowId, input) => callTool(curated, "plaky_execute_mutation_workflow", { workflowId, dryRun: false, input });
  const outcomes = {};
  mode = "entity";
  failPatchesAfter = Infinity;

  postStatus = 201;
  created = item;
  outcomes.completed = await callTool(generated, "plaky_create_item", { ...board, body: { title: "Report" } });
  outcomes.refused = await callTool(generated, "plaky_create_item", { ...board, spaceId: -1, body: { title: "Report" } });
  postStatus = 500;
  outcomes.ambiguous = await callTool(generated, "plaky_create_item", { ...board, body: { title: "Report" } });

  // A completed write whose result the tool then cannot return: its declared output schema refuses it.
  const createItem = toolNamed("plaky_create_item", "generated");
  const declared = createItem.outputSchema;
  postStatus = 201;
  createItem.outputSchema = z.strictObject({ id: z.string() });
  try {
    outcomes.unreturnable = await callTool(generated, "plaky_create_item", { ...board, body: { title: "Report" } });
  } finally {
    createItem.outputSchema = declared;
  }

  postStatus = 200;
  created = { id: 77, text: "Noted" };
  outcomes.comment = await callTool(generated, "plaky_create_item_comment", { ...board, itemId: 3, body: { text: "Noted" } });
  outcomes.curatedComment = await execute("comments.add", { spaceId: "1", boardId: "2", itemId: "3", text: "Noted" });

  // A refusal the server makes itself, which carries a code and a path of its own.
  outcomes.upload = await callTool(generated, "plaky_upload_item_file", { ...board, itemId: 3, fileBase64: "AQID", fileName: "a.bin", contentType: "not a type" });

  // A completed write whose result is over the size limit: a refusal of the server's own, with its own code, after the write.
  postStatus = 201;
  created = { id: createdId, title: "x".repeat(MAX_MCP_STRUCTURED_BYTES) };
  outcomes.oversized = await callTool(generated, "plaky_create_item", { ...board, body: { title: "Report" } });

  patches = 0;
  failPatchesAfter = 1;
  outcomes.stoppedBatch = await execute("items.updateFields", {
    ...board, updates: [{ itemId: "7", body: { Estimate: 3 } }, { itemId: "8", body: { Estimate: 4 } }, { itemId: "9", body: { Estimate: 5 } }],
  });
  failPatchesAfter = Infinity;
  postStatus = 201;
  return outcomes;
}

function tokens(value, found = new Set()) {
  if (typeof value === "string") found.add(value);
  else if (Array.isArray(value)) for (const member of value) tokens(member, found);
  else if (value !== null && typeof value === "object") for (const [name, member] of Object.entries(value)) tokens(member, found.add(name));
  return found;
}

test("a key equal to an operation ID, a target-ID name or an error name changes nothing in the outcome of a write", async () => {
  const baseline = await writeOutcomes(apiKey);
  const receipts = (outcome) => (outcome.structuredContent.receipts ?? outcome.structuredContent.error.receipts)
    .map((receipt) => [receipt.operation, receipt.status, receipt.phase, receipt.targetIds, receipt.error?.name]);
  assert.deepEqual(Object.fromEntries(Object.entries(baseline).map(([name, outcome]) => [name, outcome.isError === true])), {
    completed: false, refused: true, ambiguous: true, unreturnable: true, comment: false, curatedComment: false, upload: true,
    oversized: true, stoppedBatch: true,
  });
  const board = { spaceId: "1", boardId: "2" };
  assert.deepEqual(receipts(baseline.completed), [["createItem", "completed", "completed", { ...board, itemId: String(createdId) }, undefined]]);
  assert.deepEqual(receipts(baseline.refused), [["createItem", "failed", "preflight", {}, undefined]]);
  assert.deepEqual(receipts(baseline.ambiguous), [["createItem", "ambiguous", "response", board, "PlakyServerError"]]);
  assert.deepEqual(receipts(baseline.unreturnable), receipts(baseline.completed));
  assert.deepEqual(receipts(baseline.comment), [["createItemComment", "completed", "completed", { ...board, itemId: "3", itemCommentId: "77" }, undefined]]);
  assert.deepEqual(receipts(baseline.curatedComment), [["comments.add", "completed", "completed", { ...board, itemId: "3", commentId: "77" }, undefined]]);
  assert.deepEqual(receipts(baseline.upload), [["uploadItemFile", "failed", "preflight", {}, undefined]]);
  const { name: uploadName, code: uploadCode, path: uploadPath } = baseline.upload.structuredContent.error;
  assert.deepEqual([uploadName, uploadCode, uploadPath], ["UploadValidationError", "invalid-media-type", "contentType"]);
  assert.deepEqual(receipts(baseline.oversized), [["createItem", "completed", "completed", { ...board, itemId: String(createdId) }, undefined]]);
  const { name: limitName, code: limitCode, status: limitStatus } = baseline.oversized.structuredContent.error;
  assert.deepEqual([limitName, limitCode, limitStatus], ["McpResponseLimitError", "response-too-large", undefined]);
  assert.deepEqual(receipts(baseline.stoppedBatch), [
    ["items.updateFields", "completed", "completed", { ...board, itemId: "7" }, undefined],
    ["items.updateFields", "failed", "response", { ...board, itemId: "8" }, "PlakyValidationError"],
    ["items.updateFields", "planned", "preflight", { ...board, itemId: "9" }, undefined],
  ]);
  assert.deepEqual(
    [baseline.refused, baseline.ambiguous, baseline.unreturnable, baseline.stoppedBatch].map((outcome) => outcome.structuredContent.error.name),
    ["ZodError", "PlakyServerError", "MutationError", "PlakyPartialMutationError"],
  );
  const schemas = {
    completed: toolNamed("plaky_create_item", "generated").outputSchema,
    comment: toolNamed("plaky_create_item_comment", "generated").outputSchema,
    curatedComment: toolNamed("plaky_execute_mutation_workflow", "curated").outputSchema,
  };
  // A message is free text: the keys configured so far are replaced in it, longest first, and nowhere else.
  const expected = (content, configured) => JSON.parse(JSON.stringify(content), (name, value) => (name === "message" && typeof value === "string"
    ? configured.toSorted((left, right) => right.length - left.length).reduce((text, key) => text.replaceAll(key, MARKER), value)
    : value));
  for (const [index, key] of constantKeys.entries()) {
    const outcomes = await writeOutcomes(key);
    for (const [name, outcome] of Object.entries(outcomes)) {
      const label = `${key}, ${name}: ${JSON.stringify(outcome.structuredContent)}`;
      assert.equal(outcome.isError === true, baseline[name].isError === true, label);
      assert.deepEqual(outcome.structuredContent, expected(baseline[name].structuredContent, constantKeys.slice(0, index + 1)), label);
      assert.deepEqual(JSON.parse(outcome.content[0].text), outcome.structuredContent, label);
      if (schemas[name]) assert.equal(schemas[name].safeParse(outcome.structuredContent).success, true, label);
    }
  }

  const written = tokens(Object.values(baseline).map((outcome) => outcome.structuredContent));
  assert.deepEqual(constantKeys.filter((key) => !written.has(key)), ["plaky_create_item"]);
  for (const outcome of Object.values(baseline)) {
    for (const receipt of outcome.structuredContent.receipts ?? outcome.structuredContent.error.receipts) {
      assertEnvelopeNames(receipt.targetIds, "a target-ID name");
      assert.ok(MCP_ENVELOPE_VALUES.has(receipt.operation), receipt.operation);
      if (receipt.error) assert.ok(MCP_ENVELOPE_VALUES.has(receipt.error.name), receipt.error.name);
    }
    if (outcome.structuredContent.error) assert.ok(MCP_ENVELOPE_VALUES.has(outcome.structuredContent.error.name), outcome.structuredContent.error.name);
  }
});

test("what the caller or the API supplies in a receipt is still redacted when it holds the key", async () => {
  // The test above configured each of these keys.
  const curated = { apiKey: "createItem", mode: "curated", scopes: ["read", "write"] };
  for (const key of ["createItem", "MutationError", "items.updateFields"]) {
    const refused = await callTool(curated, "plaky_execute_mutation_workflow", { workflowId: `unknown ${key}`, input: {} });
    assert.equal(refused.isError, true, key);
    const [receipt] = refused.structuredContent.error.receipts;
    assert.deepEqual([receipt.operation, receipt.status, receipt.attempted], [`unknown ${MARKER}`, "failed", false], key);
  }
  // The same word as an API error code is the API's text, not the server's.
  mode = "entity";
  postStatus = 500;
  postErrorCode = "invalid-media-type";
  const apiCode = await callTool({ apiKey: "invalid-media-type", scopes: ["read", "write"] }, "plaky_create_item", { spaceId: 1, boardId: 2, body: { title: "Report" } });
  assert.deepEqual([apiCode.isError, apiCode.structuredContent.error.status, apiCode.structuredContent.error.code], [true, 500, MARKER]);
  // The SDK has already replaced that code when it builds the error. The server does not rely on it: a code
  // that arrives unredacted on an error with an HTTP status is searched for the key all the same.
  const apiError = await new sdk.PlakyClient({ apiKey: "invalid-media-type", serverURL })
    .request({ method: "POST", path: "/v1/public/echo", body: {} }).catch((error) => error);
  postErrorCode = 1;
  assert.deepEqual([apiError.name, apiError.status, apiError.code], ["PlakyServerError", 500, MARKER]);
  Object.defineProperty(apiError, "code", { value: "invalid-media-type" });
  const { error: direct } = toToolErrorResponse(apiError).structuredContent;
  assert.deepEqual([direct.name, direct.status, direct.code], ["PlakyServerError", 500, MARKER]);
  postStatus = 201;
  const equalsKey = await callCreateItem({ id: Number(digitsKey), title: "Report" });
  assert.notEqual(equalsKey.isError, true, JSON.stringify(equalsKey.structuredContent));
  assert.equal(equalsKey.structuredContent.id, MARKER);
  assert.deepEqual(equalsKey.structuredContent.receipts[0].targetIds, { spaceId: "1", boardId: "2", itemId: MARKER });
  assert.deepEqual(
    structuredForMcp({ operation: "createItem.", error: { name: "not MutationError" }, targetIds: { [`x${"itemCommentId"}`]: "itemCommentId" }, createItem: "commentId" }),
    { operation: `${MARKER}.`, error: { name: `not ${MARKER}` }, targetIds: { [`x${MARKER}`]: MARKER }, [MARKER]: MARKER },
  );
});

test("the envelope vocabulary holds every operation ID, target-ID name, error name and error code the server writes", () => {
  const camel = (name) => name.slice(6).replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
  const tools = new Map();
  for (const toolMode of ["curated", "generated", "all"]) {
    for (const tool of buildServer({ apiKey, serverURL, mode: toolMode, scopes: ["read", "write", "destructive"] }).tools) tools.set(tool.name, tool);
  }
  const missing = (words, vocabulary) => [...new Set(words)].filter((word) => !vocabulary.has(word));
  assert.equal(metadata.operations.length, 35);
  // An operation ID, and the name a refused call is recorded under, which the server derives from the tool name.
  const operations = [
    ...metadata.operations.map((operation) => operation.operationId),
    ...[...tools.values()].filter((tool) => !tool.annotations.readOnlyHint).map((tool) => camel(tool.name)),
  ];
  assert.ok(operations.includes("executeMutationWorkflow") && operations.includes("overrideSubscriptions"), operations.join(" "));
  assert.deepEqual(missing(operations, MCP_ENVELOPE_VALUES), []);
  // A generated tool names its targets after the path parameters and the ID properties of the body.
  const targetNames = metadata.operations.flatMap((operation) => [
    ...(operation.parameters ?? []).filter((parameter) => parameter.in === "path").map((parameter) => parameter.name),
    ...(operation.request?.targetIdProperties ?? []),
  ]);
  assert.ok(targetNames.includes("itemCommentId") && targetNames.includes("repliesToId"), targetNames.join(" "));
  assert.deepEqual(missing(targetNames, MCP_ENVELOPE_NAMES), []);
  const errorNames = [
    ...Object.entries(sdk).filter(([, value]) => typeof value === "function" && value.prototype instanceof Error).map(([name]) => name),
    new McpMutationAttemptError("x", []).name, new McpResponseLimitError().name, new UsageError("x").name,
    new z.ZodError([]).name, ...[Error, TypeError, RangeError, SyntaxError].map((type) => type.name),
  ];
  assert.ok(errorNames.length >= 31 && errorNames.includes("PlakyValidationError"), errorNames.join(" "));
  assert.deepEqual(missing(errorNames, MCP_ENVELOPE_VALUES), []);
  // Every refusal the upload checks can make, by its code and path.
  const uploadRefusals = [
    () => sdk.validateUploadLimit(0), () => sdk.validateUploadFileName(""), () => sdk.normalizeUploadMediaType(""),
    () => sdk.decodeBase64Upload("!"), () => sdk.decodeBase64Upload("AQID", 1), () => sdk.validateBlobUpload({}, "a", undefined),
  ].map((refuse) => {
    try {
      refuse();
    } catch (error) {
      return error;
    }
    return undefined;
  });
  assert.ok(uploadRefusals.every((error) => error instanceof sdk.UploadValidationError), String(uploadRefusals));
  assert.deepEqual([...new Set(uploadRefusals.map((error) => error.code))].sort(),
    ["invalid-base64", "invalid-filename", "invalid-limit", "invalid-media-type", "upload-too-large"]);
  const codes = [
    new McpResponseLimitError().code, new sdk.PlakyOutputLimitError("items", 1).code, new sdk.PlakyMaterializationLimitError("items", 1).code,
    ...uploadRefusals.flatMap((error) => [error.code, error.path]),
  ];
  assert.deepEqual(missing(codes, MCP_ENVELOPE_VALUES), []);
});
