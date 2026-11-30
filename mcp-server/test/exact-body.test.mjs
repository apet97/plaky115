import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { z } from "zod";
import metadata from "../../openapi/plaky115-operation-metadata.json" with { type: "json" };
import { boundedArray } from "../esm/runtime/bounded-array.js";
import { refuseInexactJson } from "../esm/runtime/exact-json.js";
import { createPlakyHttpHandler } from "../esm/server/index.js";
import { rawTools } from "../esm/tools/raw/index.js";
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

test("a read workflow input with an own __proto__ key or an inexact integer returns an error before any request", async (t) => {
  const { call, upstream } = await harness(t);
  for (const [input, literals, message] of [
    [{ ...board, query: "x", "@proto@": { x: 1 } }, PROTO, /input\.__proto__/],
    [{ ...board, query: "x", limit: "@number@" }, unsafe("9007199254740993"), /input\.limit: .*cannot be carried exactly through JSON/],
  ]) {
    const result = await call("plaky_execute_read_workflow", { workflowId: "items.search", input }, literals);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.match(result.content[0].text, message);
  }
  assert.deepEqual(upstream, []);
});

test("a completed write whose response has null in an optional array stays completed and keeps its created ID", async (t) => {
  const replies = {
    plaky_create_item: () => Response.json({ id: 31, title: "t", fields: null }, { status: 201 }),
    plaky_create_item_comment: () => Response.json({ id: 32, content: "c", reactions: null, replies: null }),
    plaky_update_item_field: () => Response.json({ id: 3, title: "t", fields: null }),
    plaky_update_item_fields: () => Response.json({ id: 3, title: "t", fields: null }),
    plaky_update_item_comment: () => Response.json({ id: 32, content: "c", reactions: null, replies: null }),
  };
  let current;
  const { call, upstream } = await harness(t, () => replies[current]());
  const item = { ...board, itemId: "3" };
  const comment = { ...item, itemCommentId: "32" };
  for (const [name, args, targetIds] of [
    ["plaky_create_item", { ...board, body: { title: "t" } }, { spaceId: "1", boardId: "2", itemId: "31" }],
    ["plaky_create_item_comment", { ...item, body: { text: "c" } }, { spaceId: "1", boardId: "2", itemId: "3", itemCommentId: "32" }],
    ["plaky_update_item_field", { ...item, itemFieldKey: "f", body: { value: "x" } }, { spaceId: "1", boardId: "2", itemId: "3" }],
    ["plaky_update_item_fields", { ...item, body: { f: "x" } }, { spaceId: "1", boardId: "2", itemId: "3" }],
    ["plaky_update_item_comment", { ...comment, body: { text: "c" } }, { spaceId: "1", boardId: "2", itemId: "3", itemCommentId: "32" }],
  ]) {
    current = name;
    for (const includeRaw of [false, true]) {
      const result = await call(name, { ...args, includeRaw });
      assert.equal(result.isError, undefined, `${name} ${JSON.stringify(result.structuredContent)}`);
      assert.deepEqual(result.structuredContent.receipts.map((receipt) => [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]),
        [["completed", true, false, targetIds]], name);
    }
  }
  assert.equal(upstream.length, 10);
});

test("every operation that declares an optional response array accepts null there, in validation and in its published schema", async (t) => {
  const declaring = metadata.operations.filter((operation) => operation.success.optionalArrayProperties?.length > 0);
  assert.deepEqual(declaring.map((operation) => operation.operationId).sort(), [
    "createItem", "createItemComment", "getBoard", "getItem", "getSpace", "getSubscriptions", "getTeam",
    "moveItemToGroup", "updateItemComment", "updateItemField", "updateItemFields",
  ]);
  let current;
  const { call } = await harness(t, () => Response.json(
    { id: 7, ...Object.fromEntries(current.success.optionalArrayProperties.map((name) => [name, null])) },
    { status: current.success.status },
  ));
  const bodies = { createItem: { title: "t" }, createItemComment: { text: "c" }, updateItemComment: { text: "c" },
    updateItemField: { value: "x" }, updateItemFields: { f: "x" }, moveItemToGroup: { itemGroupId: "9" } };
  for (const operation of declaring) {
    current = operation;
    const args = rawArguments(operation, bodies[operation.operationId]);
    if (args.body === undefined) delete args.body;
    const result = await call(operation.mcpName, args);
    assert.equal(result.isError, undefined, `${operation.mcpName} ${JSON.stringify(result.structuredContent ?? result.content)}`);
    const published = z.toJSONSchema(rawTools.find((tool) => tool.name === operation.mcpName).outputSchema, { io: "output" });
    for (const name of operation.success.optionalArrayProperties) {
      assert.deepEqual(published.properties[name], { anyOf: [{ type: "array", items: {} }, { type: "null" }] }, `${operation.mcpName} ${name}`);
      assert.ok(!(published.required ?? []).includes(name), `${operation.mcpName} ${name}`);
    }
  }
});

test("a write response without its created ID, or with a non-array in an array position, is still ambiguous", async (t) => {
  let reply;
  const { call } = await harness(t, () => reply);
  for (const body of [{ title: "t", fields: null }, { id: 31, fields: "not-an-array" }, { id: 31.5, fields: null }]) {
    reply = Response.json(body, { status: 201 });
    const result = await call("plaky_create_item", { ...board, body: { title: "t" } });
    assert.equal(result.isError, true, JSON.stringify(body));
    const [receipt] = result.structuredContent.error.receipts;
    assert.deepEqual([receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds.itemId],
      ["ambiguous", true, true, undefined], JSON.stringify(body));
  }
});

// The check runs on every JSON body before its schema, so its own cost must not grow with the paths it would
// report. It is run in a child process with a heap a few times the size of the parsed body: a check that keeps a
// path per element, or copies the path at each level, exhausts that heap or the time allowed.
test("the exact-body check on a wide, deep or deep and wide body costs no more than reading it", { timeout: 60_000 }, async () => {
  const module = new URL("../esm/runtime/exact-json.js", import.meta.url).href;
  const shapes = {
    wide: '"[" + "1,".repeat(2_000_000) + "1]"',
    deep: '"[".repeat(60_000) + "1" + "]".repeat(60_000)',
    deepAndWide: '"[".repeat(2_000) + "1,".repeat(200_000) + "1" + "]".repeat(2_000)',
    inexactAtDepth: '"[".repeat(60_000) + "1e21" + "]".repeat(60_000)',
  };
  for (const [name, text] of Object.entries(shapes)) {
    const program = `const { refuseInexactJson } = await import(${JSON.stringify(module)});
      const value = JSON.parse(${text}); let issues = 0; const started = performance.now();
      const ok = refuseInexactJson(value, { addIssue() { issues++; } });
      process.stdout.write(JSON.stringify({ ok, issues, ms: performance.now() - started }));`;
    const { stdout } = await promisify(execFile)(process.execPath,
      ["--max-old-space-size=160", "--input-type=module", "-e", program], { timeout: 20_000 });
    const { ok, issues, ms } = JSON.parse(stdout);
    assert.deepEqual([ok, issues], name === "inexactAtDepth" ? [false, 1] : [true, 0], name);
    assert.ok(ms < 1_500, `${name} took ${Math.round(ms)} ms`);
  }
});

test("the exact-body check reports the first eight findings in document order with their paths", () => {
  const issues = [];
  const value = JSON.parse('{"a":[1,1e21,{"__proto__":1,"b":2e21}],"c":{"d":3e21},"":4e21,"e":[5e21,6e21,7e21,8e21,9e21]}');
  assert.equal(refuseInexactJson(value, { addIssue: issue => issues.push(issue.path) }, ["body"]), false);
  assert.deepEqual(issues, [
    ["body", "a", 1], ["body", "a", 2, "__proto__"], ["body", "a", 2, "b"], ["body", "c", "d"], ["body", ""],
    ["body", "e", 0], ["body", "e", 1], ["body", "e", 2],
  ]);
  const root = [];
  assert.equal(refuseInexactJson(1e21, { addIssue: issue => root.push(issue.path) }), false);
  assert.deepEqual(root, [[]]);
});

// Every array the caller supplies whose length no schema limits, filled with elements it refuses up to the default
// request size. The whole call runs in a child process with a 256 MB heap, which an issue per element exhausts.
test("an array of elements the tool refuses is refused with at most eight of them reported, whatever its length", { timeout: 120_000 }, async () => {
  const at = '"spaceId":1,"boardId":2';
  const plan = (workflowId, input) => ["plaky_plan_mutation", `{"workflowId":"${workflowId}","input":{${at},${input}}}`];
  const shapes = {
    "body.subscribedUserIds": ["plaky_create_item", `{${at},"body":{"subscribedUserIds":@}}`, '""'],
    "body.userIds": ["plaky_override_subscriptions", `{${at},"itemId":3,"body":{"userIds":@,"teamIds":[]}}`, "[]"],
    "input.userIds": [...plan("items.overrideSubscriptions", '"itemId":3,"userIds":@,"teamIds":[]'), "[]"],
    "input.body.subscribedUserIds": [...plan("items.create", '"body":{"title":"t","subscribedUserIds":@}'), "[]"],
    "input.updates": [...plan("items.bulkUpdate", '"updates":@'), "[]"],
    "input.csvSchema": ["plaky_execute_read_workflow", `{"workflowId":"export.items","input":{${at},"csvSchema":@}}`, "[]"],
    expand: ["plaky_list_items", `{${at},"expand":@}`, "1"],
    emails: ["plaky_list_users", '{"emails":@}', "1"],
  };
  const entry = new URL("../esm/server/index.js", import.meta.url).href;
  for (const [path, [name, args, element]] of Object.entries(shapes)) {
    const program = `const { createPlakyHttpHandler } = await import(${JSON.stringify(entry)});
      let sent = 0; globalThis.fetch = async () => { sent++; return Response.json({}); };
      const array = "[" + Array(Math.floor(4_100_000 / ${element.length + 1})).fill(${JSON.stringify(element)}).join(",") + "]";
      const meta = '{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"t","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}';
      const body = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${name}","arguments":' + ${JSON.stringify(args)}.replace("@", array) + ',"_meta":' + meta + "}}";
      const handler = createPlakyHttpHandler(${JSON.stringify(options)});
      const response = await handler.fetch(new Request("http://localhost/mcp", { method: "POST", body, headers: {
        host: "localhost", authorization: "Bearer ${token}", "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "${name}" } }));
      const { result } = await response.json();
      process.stdout.write(JSON.stringify({ sent, status: response.status, isError: result.isError, text: result.content[0].text }));
      process.exit(0);`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--max-old-space-size=256", "--input-type=module", "-e", program], { timeout: 30_000 });
    const { sent, status, isError, text } = JSON.parse(stdout);
    assert.deepEqual([sent, status, isError], [0, 200, true], path);
    const reported = text.split(path + (path === "input.updates" ? ":" : ".")).length - 1;
    assert.ok(reported >= 1 && reported <= 8, `${path}: ${reported} reported in ${text.slice(0, 200)}`);
  }
});

test("a bounded array reports bad elements at their own index and leaves good ones and the array's own rules unchanged", () => {
  const schema = boundedArray(z.array(z.strictObject({ name: z.string().min(1) })).max(20));
  const issues = value => schema.safeParse(value).error?.issues.map(issue => issue.path.join(".")) ?? [];
  const good = { name: "n" };
  assert.deepEqual(schema.parse([good, { name: "m" }]), [good, { name: "m" }]);
  assert.deepEqual(schema.parse([]), []);
  assert.deepEqual(issues([good, {}, good, { name: 1 }, { name: "n", extra: 1 }]), ["1.name", "3.name", "4"]);
  assert.deepEqual(issues(Array(20).fill({})), Array.from({ length: 8 }, (_, index) => `${index}.name`));
  assert.deepEqual(issues([good, ...Array(19).fill({})]), Array.from({ length: 8 }, (_, index) => `${index + 1}.name`));
  assert.deepEqual(issues([{ extra: 1 }, { name: "n", one: 1 }]), ["0.name", "0", "1"]);
  assert.deepEqual(issues(Array(21).fill(good)), [""]);
  for (const value of [undefined, null, "text", {}, { 0: good, length: 1 }]) assert.deepEqual(issues(value), [""], String(value));
  assert.deepEqual(z.toJSONSchema(schema, { io: "input" }), z.toJSONSchema(z.array(z.strictObject({ name: z.string().min(1) })).max(20), { io: "input" }));
  // As a property it is published as the plain array is, and required where that is.
  const published = wrap => {
    const array = () => wrap(z.array(z.string()).max(3));
    return z.toJSONSchema(z.strictObject({ plain: array(), described: array().describe("d"), transformed: array().transform(value => value).describe("d"), optional: array().optional() }), { io: "input" });
  };
  assert.deepEqual(published(boundedArray), published(array => array));
  assert.deepEqual(published(boundedArray).required, ["plain", "described", "transformed"]);
});
