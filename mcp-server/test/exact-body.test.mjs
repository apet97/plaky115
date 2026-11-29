import assert from "node:assert/strict";
import { test } from "node:test";
import metadata from "../../openapi/plaky115-operation-metadata.json" with { type: "json" };
import { createPlakyHttpHandler } from "../esm/server/index.js";
import { MUTATION_WORKFLOW_IDS } from "../esm/tools/curated/workflow-schemas.js";

const token = "exact-body-bearer-fixture-value";
const options = {
  apiKey: "exact-body-fixture-credential", authToken: token, mode: "all", scopes: ["read", "write", "destructive"],
  serverURL: "https://plaky.test",
};
const jsonOperations = metadata.operations.filter((operation) => operation.request.kind === "json");
const board = { spaceId: "1", boardId: "2" };

// The tool call travels as JSON text, as it does from a real client. Each [marker, literal] pair puts a
// spelling into that text which no JavaScript value serializes to: an own "__proto__" key, or a number
// literal the parser cannot read exactly.
async function harness(t, reply = () => Response.json({ id: 3, fields: [] })) {
  const upstream = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    upstream.push(`${init.method} ${new URL(input).pathname} ${init.body ?? ""}`);
    return reply(init.method, new URL(input).pathname);
  });
  const handler = createPlakyHttpHandler(options);
  t.after(handler.close);
  const call = async (name, args, literals = []) => {
    let body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "exact-body-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    } } });
    for (const [marker, literal] of literals) {
      assert.ok(body.includes(marker), marker);
      body = body.replaceAll(marker, literal);
    }
    const response = await handler.fetch(new Request("http://localhost/mcp", { method: "POST", body, headers: {
      host: "localhost", authorization: `Bearer ${token}`, "content-type": "application/json",
      accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": name,
    } }));
    assert.equal(response.status, 200);
    return JSON.parse(await response.text()).result;
  };
  return { call, upstream };
}

const PROTO = [['"@proto@"', '"__proto__"']];
const unsafe = (literal) => [['"@number@"', literal]];

function rawArguments(operation, body) {
  const path = Object.fromEntries((operation.parameters ?? []).filter((parameter) => parameter.in === "path")
    .map((parameter) => [parameter.name, parameter.schema.type === "string" ? "field-1" : "1"]));
  return { ...path, body };
}

function refusedUnattempted(result, message, label) {
  assert.equal(result.isError, true, label);
  const { error } = result.structuredContent;
  assert.match(error.message, message, label);
  assert.deepEqual([error.attempted, error.mayHaveCommitted, error.phase], [false, false, "preflight"], label);
  assert.deepEqual(error.receipts.map((receipt) => [receipt.status, receipt.attempted, receipt.mayHaveCommitted]), [["failed", false, false]], label);
}

async function refusedByEveryTool(t, input, literals, message) {
  const { call, upstream } = await harness(t);
  assert.ok(jsonOperations.length >= 11);
  for (const operation of jsonOperations) {
    refusedUnattempted(await call(operation.mcpName, rawArguments(operation, input), literals), message, operation.mcpName);
  }
  for (const workflowId of MUTATION_WORKFLOW_IDS) {
    const plan = await call("plaky_plan_mutation", { workflowId, input: { ...board, ...input } }, literals);
    assert.equal(plan.isError, true, workflowId);
    assert.equal(plan.structuredContent, undefined, workflowId);
    assert.match(plan.content[0].text, message, workflowId);
    for (const dryRun of [true, false]) {
      refusedUnattempted(await call("plaky_execute_mutation_workflow", { workflowId, input: { ...board, ...input }, dryRun }, literals), message, workflowId);
    }
  }
  assert.deepEqual(upstream, []);
}

test("an own __proto__ key is refused by every raw JSON body and every mutation workflow before any request", async (t) => {
  await refusedByEveryTool(t, { "@proto@": "p" }, PROTO, /__proto__/);
});

test("an own __proto__ key nested in a body is refused before any request", async (t) => {
  await refusedByEveryTool(t, { nested: [{ "@proto@": { x: 1 } }] }, PROTO, /nested\.0\.__proto__/);
});

test("a body with an own __proto__ key is never sent without it, and ordinary object names are sent as given", async (t) => {
  const { call, upstream } = await harness(t);
  const item = { ...board, itemId: "3" };
  const fields = { "@proto@": "p", constructor: "c", toString: "t", normal: 1 };
  refusedUnattempted(await call("plaky_update_item_fields", { ...item, body: fields }, PROTO), /body\.__proto__/, "raw field map");
  refusedUnattempted(await call("plaky_update_item_field", { ...item, itemFieldKey: "f", body: { "@proto@": { x: 1 }, value: "x" } }, PROTO),
    /body\.__proto__/, "raw loose object");
  const updates = { ...board, updates: [{ itemId: "3", body: fields }] };
  const plan = await call("plaky_plan_mutation", { workflowId: "items.updateFields", input: updates }, PROTO);
  assert.equal(plan.isError, true);
  assert.equal(plan.structuredContent, undefined);
  assert.match(plan.content[0].text, /input\.updates\.0\.body\.__proto__/);
  refusedUnattempted(await call("plaky_execute_mutation_workflow", { workflowId: "items.updateFields", input: updates, dryRun: false }, PROTO),
    /input\.updates\.0\.body\.__proto__/, "curated field map");
  assert.deepEqual(upstream, []);

  const ordinary = { constructor: "c", toString: "t", hasOwnProperty: "h", prototype: "p", normal: 1 };
  const sent = await call("plaky_update_item_fields", { ...item, body: ordinary });
  assert.equal(sent.isError, undefined);
  assert.deepEqual(upstream, [`PATCH /v1/public/spaces/1/boards/2/items/3/fields ${JSON.stringify(ordinary)}`]);
});

const INEXACT = /cannot be carried exactly through JSON/;

test("an integer outside the safe range is refused by every raw JSON body and every mutation workflow before any request", async (t) => {
  await refusedByEveryTool(t, { nested: { values: ["@number@"] } }, unsafe("9007199254740993"), INEXACT);
});

test("a body number the server cannot have read exactly is refused, and every exact number is sent as given", async (t) => {
  const { call, upstream } = await harness(t);
  const field = { ...board, itemId: "3", itemFieldKey: "number-1", body: { value: "@number@" } };
  for (const literal of ["9007199254740993", "9007199254740992", "-9007199254740992", "9223372036854775807", "1e21", "1.5e300", "[[9007199254740993]]"]) {
    refusedUnattempted(await call("plaky_update_item_field", field, unsafe(literal)), /body\.value[.\d]*: .*cannot be carried exactly through JSON/, literal);
  }
  const updates = { ...board, updates: [{ itemId: "3", body: { Estimate: "@number@" } }] };
  const plan = await call("plaky_plan_mutation", { workflowId: "items.updateFields", input: updates }, unsafe("9007199254740993"));
  assert.equal(plan.isError, true);
  assert.equal(plan.structuredContent, undefined);
  assert.match(plan.content[0].text, /input\.updates\.0\.body\.Estimate: .*cannot be carried exactly through JSON/);
  refusedUnattempted(await call("plaky_execute_mutation_workflow", { workflowId: "items.updateFields", input: updates, dryRun: false },
    unsafe("9007199254740993")), INEXACT, "curated field value");
  assert.deepEqual(upstream, []);

  const exact = ["9007199254740991", "-9007199254740991", "0.1", "1e-7", "-0", "1.5", '"9007199254740993"'];
  for (const literal of exact) {
    const sent = await call("plaky_update_item_field", field, unsafe(literal));
    assert.equal(sent.isError, undefined, literal);
  }
  assert.deepEqual(upstream, exact.map((literal) => `PATCH /v1/public/spaces/1/boards/2/items/3/fields/number-1 {"value":${JSON.stringify(JSON.parse(literal))}}`));
});

