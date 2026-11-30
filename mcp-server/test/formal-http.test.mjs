// Coupled traces for the MutationReceipts model over the loopback MCP HTTP listener.
// scripts/verify-formal.mjs binds these exact titles. The Plaky upstream is a local fixture.
import assert from "node:assert/strict";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { MCP_HTTP_SHUTDOWN_GRACE_MS, startPlakyHttpServer } from "../esm/server/index.js";

const apiKey = "formal-http-plaky-fixture-key";
const token = "formal-http-bearer-fixture-value";
const revision = "2026-07-28";
const HOLD = Symbol("hold");
const createdId = "9223372036854775807";
const created = () => ({ status: 201, body: { id: createdId } });
const createItem = { spaceId: 1, boardId: 2, body: {} };
const completedCreate = [{
  operation: "createItem", index: 0, status: "completed", attempted: true, mayHaveCommitted: false,
  phase: "completed", targetIds: { spaceId: "1", boardId: "2", itemId: createdId },
}];

async function upstreamFixture(t, reply = created) {
  const requests = [];
  const waiters = [];
  const server = createServer((req, res) => {
    const aborted = Promise.withResolvers();
    const entry = { method: req.method, path: new URL(req.url, "http://upstream.test").pathname, aborted: aborted.promise };
    res.on("close", () => { if (!res.writableFinished) aborted.resolve(); });
    requests.push(entry);
    for (const check of waiters.splice(0)) check();
    req.resume().on("end", async () => {
      const answer = await reply(entry);
      if (answer !== HOLD && !res.destroyed) res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    wire: () => requests.map(entry => entry.method + " " + entry.path),
    arrived: count => new Promise(resolve => {
      const check = () => requests.length >= count ? resolve(requests[count - 1]) : waiters.push(check);
      check();
    }),
    seen: predicate => new Promise(resolve => {
      const check = () => {
        const hit = requests.find(predicate);
        if (hit) resolve(hit);
        else waiters.push(check);
      };
      check();
    }),
  };
}

async function mcpFixture(t, upstream, extra = {}) {
  const server = await startPlakyHttpServer({
    apiKey, authToken: token, mode: "all", scopes: ["read", "write"], serverURL: upstream.url, host: "127.0.0.1", port: 0, ...extra,
  });
  t.after(server.close);
  return server;
}

function rpc(method, params = {}, { id = 1, name, progressToken } = {}) {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": revision,
    "io.modelcontextprotocol/clientInfo": { name: "formal-http", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
    ...(progressToken === undefined ? {} : { progressToken }),
  };
  return {
    headers: {
      authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": revision, "mcp-method": method, ...(name === undefined ? {} : { "mcp-name": name }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta } }),
  };
}

const toolCall = (name, args, options = {}) => rpc("tools/call", { name, arguments: args }, { ...options, name });
const workflow = (workflowId, input, options) =>
  toolCall("plaky_execute_mutation_workflow", { workflowId, input, dryRun: false }, options);

function open(server, call, { headers = {}, chunks, path = server.path, method = "POST" } = {}) {
  const framing = method === "GET" ? {} : chunks ? { "transfer-encoding": "chunked" } : { "content-length": Buffer.byteLength(call.body) };
  const merged = Object.fromEntries(Object.entries({ ...call.headers, ...framing, ...headers }).filter(([, value]) => value !== undefined));
  const req = httpRequest({ host: "127.0.0.1", port: server.port, path, method, agent: false, headers: merged });
  const response = new Promise((resolve, reject) => {
    req.on("error", reject);
    req.on("response", res => {
      const parts = [];
      res.on("data", part => parts.push(part));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"] ?? "", text: Buffer.concat(parts).toString() }));
    });
  });
  response.catch(() => {});
  if (method === "GET") req.end();
  else if (chunks) {
    for (const chunk of chunks) req.write(chunk);
    req.end();
  } else req.end(call.body);
  return { response, disconnect: () => req.destroy() };
}

const post = (server, call, options) => open(server, call, options).response;

function decode(response) {
  if (!response.type.startsWith("text/event-stream")) return { message: JSON.parse(response.text), notifications: [] };
  const frames = response.text.split("\n\n").flatMap(frame =>
    frame.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6))));
  return { message: frames.find(frame => "result" in frame || "error" in frame), notifications: frames.filter(frame => "method" in frame) };
}

async function result(server, call, options) {
  const response = await post(server, call, options);
  assert.equal(response.status, 200, response.text);
  const { message } = decode(response);
  assert.ok(message?.result, response.text);
  return message.result;
}

function rawRequest(server, call, headers = {}) {
  const all = { host: `127.0.0.1:${server.port}`, ...call.headers, "content-length": Buffer.byteLength(call.body), ...headers };
  const lines = Object.entries(all).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}\r\n`);
  return `POST ${server.path} HTTP/1.1\r\n${lines.join("")}\r\n${call.body}`;
}

// The complete responses at the start of the bytes one connection has delivered so far.
function wireResponses(received) {
  const responses = [];
  let rest = received.toString("latin1");
  for (;;) {
    const split = rest.indexOf("\r\n\r\n");
    if (split === -1) return responses;
    const [statusLine, ...lines] = rest.slice(0, split).split("\r\n");
    const headers = Object.fromEntries(lines.map(line => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
    rest = rest.slice(split + 4);
    let text = "";
    if (headers["transfer-encoding"] === "chunked") {
      for (;;) {
        const end = rest.indexOf("\r\n");
        const size = end === -1 ? Number.NaN : Number.parseInt(rest.slice(0, end), 16);
        if (Number.isNaN(size) || rest.length < end + 2 + size + 2) return responses;
        text += rest.slice(end + 2, end + 2 + size);
        rest = rest.slice(end + 2 + size + 2);
        if (size === 0) break;
      }
    } else {
      const size = Number(headers["content-length"] ?? 0);
      if (rest.length < size) return responses;
      text = rest.slice(0, size);
      rest = rest.slice(size);
    }
    responses.push({ status: Number(statusLine.split(" ")[1]), type: headers["content-type"] ?? "", connection: headers.connection ?? "", text });
  }
}

// One client connection that the test writes to in steps. `closed` settles with every complete response once the
// connection has ended, and `responses(count)` once that many have arrived.
function rawConnection(t, server, options = {}) {
  const socket = connect({ port: server.port, host: "127.0.0.1", ...options });
  const closed = Promise.withResolvers();
  const waiters = [];
  let received = Buffer.alloc(0);
  let ended = false;
  const settle = () => {
    const responses = wireResponses(received);
    for (const waiter of waiters.splice(0)) {
      if (ended || responses.length >= waiter.count) waiter.resolve(responses);
      else waiters.push(waiter);
    }
  };
  socket.on("data", part => { received = Buffer.concat([received, part]); settle(); });
  socket.on("error", () => undefined);
  socket.on("close", () => { ended = true; settle(); closed.resolve(wireResponses(received)); });
  t.after(() => socket.destroy());
  return {
    socket,
    closed: closed.promise,
    bytes: () => received.length,
    text: () => received.toString("latin1"),
    write: text => socket.write(text, "latin1"),
    responses: count => new Promise(resolve => { waiters.push({ count, resolve }); settle(); }),
  };
}

function pipelined(t, server, text) {
  const connection = rawConnection(t, server);
  connection.write(text);
  return connection.closed;
}

const refusal = { error: "Pipelined requests are not supported" };
const receiptsOf = response => decode(response).message.result.structuredContent.receipts;
// Long enough for the listener to read and answer bytes already written on loopback, and far inside every
// server timeout. A request that is only parsed after this would be served as keep-alive reuse and fail the trace.
const settled = () => new Promise(resolve => setTimeout(resolve, 150));

test("HTTP rejections before tool dispatch send no upstream request", { timeout: 15_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const server = await mcpFixture(t, upstream, { maxRequestBodySize: 2048 });
  const call = toolCall("plaky_create_item", createItem);
  const oversized = { ...call, body: call.body + " ".repeat(2049 - Buffer.byteLength(call.body)) };
  const legacy = { ...call, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "plaky_create_item", arguments: createItem } }) };
  const future = { ...call, body: call.body.replace(revision, "2099-01-01") };
  for (const [status, label, request, options] of [
    [401, "missing bearer", call, { headers: { authorization: undefined } }],
    [401, "wrong bearer", call, { headers: { authorization: "Bearer " + token + "x" } }],
    [401, "Plaky key as bearer", call, { headers: { authorization: "Bearer " + apiKey } }],
    [403, "foreign Host", call, { headers: { host: "plaky.example" } }],
    [403, "foreign Origin", call, { headers: { origin: "https://plaky.example" } }],
    [404, "other route", call, { path: server.path + "/other" }],
    [413, "declared body over the limit", oversized, {}],
    [413, "chunked body over the limit", oversized, { chunks: [call.body, oversized.body.slice(call.body.length)] }],
    [415, "non-JSON media type", call, { headers: { "content-type": "text/plain" } }],
    [400, "invalid JSON", { ...call, body: call.body.slice(0, -1) }, {}],
    [400, "trailing bytes after a complete message", { ...call, body: call.body + "{}" }, {}],
    [400, "missing protocol header", call, { headers: { "mcp-protocol-version": undefined } }],
    [400, "tool name header naming another tool", call, { headers: { "mcp-name": "plaky_get_space" } }],
    [400, "unsupported protocol revision", future, { headers: { "mcp-protocol-version": "2099-01-01" } }],
    [400, "2025-era request", legacy, { headers: { "mcp-protocol-version": undefined, "mcp-method": undefined, "mcp-name": undefined } }],
    [405, "GET", call, { method: "GET" }],
    [405, "TRACE", call, { method: "TRACE" }],
  ]) {
    const response = await post(server, request, options);
    assert.equal(response.status, status, label + ": " + response.text);
    assert.doesNotMatch(response.text, /"receipts"|completed/, label);
    assert.deepEqual(upstream.wire(), [], label);
  }
  const admitted = await result(server, call);
  assert.deepEqual(admitted.structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), ["POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP tool gating uses the startup scopes and verified token scopes cannot widen them", { timeout: 15_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const verifier = { authToken: undefined, tokenVerifier: async value =>
    value === token ? { token: value, clientId: "formal-http", scopes: ["read", "write", "destructive"] } : undefined };
  const scopes = ["read"];
  const readOnly = await mcpFixture(t, upstream, { ...verifier, scopes });
  scopes.push("write", "destructive");
  const listed = (await result(readOnly, rpc("tools/list"))).tools;
  assert.ok(listed.length > 0 && listed.every(tool => tool.annotations.readOnlyHint === true));
  for (const call of [
    toolCall("plaky_create_item", createItem),
    toolCall("plaky_delete_item", { spaceId: 1, boardId: 2, itemId: 3 }),
    workflow("comments.add", { spaceId: "1", boardId: "2", itemId: "3", text: "Fixture" }),
  ]) {
    const { message } = decode(await post(readOnly, call));
    assert.match(message.error.message, /not found/i);
    assert.equal(message.result, undefined);
  }
  assert.deepEqual(upstream.wire(), []);

  const writer = await mcpFixture(t, upstream, verifier);
  const { message } = decode(await post(writer, toolCall("plaky_delete_item", { spaceId: 1, boardId: 2, itemId: 3 })));
  assert.match(message.error.message, /not found/i);
  const denied = await result(writer, workflow("items.overrideSubscriptions", { spaceId: "1", boardId: "2", itemId: "3", userIds: [], teamIds: [] }));
  assert.equal(denied.isError, true);
  assert.match(denied.structuredContent.error.message, /destructive scope/);
  assert.deepEqual([denied.structuredContent.error.attempted, denied.structuredContent.error.mayHaveCommitted], [false, false]);
  assert.deepEqual(upstream.wire(), []);
  assert.deepEqual((await result(writer, toolCall("plaky_create_item", createItem))).structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), ["POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP client disconnect during preflight aborts the resolver read and sends no write", { timeout: 15_000 }, async t => {
  const upstream = await upstreamFixture(t, entry => entry.method === "GET" ? HOLD : created());
  const server = await mcpFixture(t, upstream);
  const pending = open(server, workflow("items.create", { space: "Space", board: "Board", body: {} }));
  const held = await upstream.seen(entry => entry.method === "GET");
  pending.disconnect();
  await held.aborted;
  await assert.rejects(pending.response);
  const sentinel = await result(server, toolCall("plaky_create_item", createItem, { id: 2 }));
  assert.deepEqual(sentinel.structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), ["GET /v1/public/spaces", "POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP client disconnect after dispatch aborts one write and leaves later batch items unsent", { timeout: 15_000 }, async t => {
  const fields = id => `PATCH /v1/public/spaces/1/boards/2/items/${id}/fields`;
  const upstream = await upstreamFixture(t, entry =>
    entry.method === "PATCH" ? entry.path.includes("/items/101/") ? HOLD : { status: 200, body: {} } : created());
  const server = await mcpFixture(t, upstream);
  const updates = ["100", "101", "102"].map(itemId => ({ itemId, body: { Status: "Done" } }));
  const pending = open(server, workflow("items.bulkUpdate", { spaceId: "1", boardId: "2", updates }));
  const held = await upstream.seen(entry => entry.path.includes("/items/101/"));
  assert.deepEqual(upstream.wire(), [fields(100), fields(101)]);
  pending.disconnect();
  await held.aborted;
  await assert.rejects(pending.response);
  const sentinel = await result(server, toolCall("plaky_create_item", createItem, { id: 2 }));
  assert.deepEqual(sentinel.structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), [fields(100), fields(101), "POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP body limit rejects before dispatch and never replaces a dispatched receipt", { timeout: 15_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const limit = 2048;
  const server = await mcpFixture(t, upstream, { maxRequestBodySize: limit, responseMode: "json" });
  const call = toolCall("plaky_create_item", createItem);
  const size = Buffer.byteLength(call.body);
  const padding = " ".repeat(limit - size);
  const post1 = "POST /v1/public/spaces/1/boards/2/items";

  const atLimit = await result(server, call, { chunks: [call.body, padding.slice(0, 700), padding.slice(700)] });
  assert.deepEqual(atLimit.structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), [post1]);

  const over = await post(server, call, { chunks: [call.body, padding, " "] });
  assert.equal(over.status, 413);
  assert.deepEqual(JSON.parse(over.text), { error: "Payload too large" });
  assert.deepEqual(upstream.wire(), [post1]);

  const second = toolCall("plaky_create_item", createItem, { id: 2 });
  const tooLarge = { ...second, body: second.body + " ".repeat(limit + 1 - Buffer.byteLength(second.body)) };
  const [first, rejected, ...rest] = await pipelined(t, server, rawRequest(server, call) + rawRequest(server, tooLarge, { connection: "close" }));
  assert.deepEqual(rest, []);
  assert.equal(first.status, 200);
  assert.deepEqual(receiptsOf(first), completedCreate);
  assert.equal(rejected.status, 400);
  assert.deepEqual(JSON.parse(rejected.text), refusal);
  assert.deepEqual(upstream.wire(), [post1, post1]);

  const both = await pipelined(t, server, rawRequest(server, call) + rawRequest(server, second, { connection: "close" }));
  const [served, refused, ...others] = both;
  assert.deepEqual(others, []);
  assert.deepEqual([served.status, decode(served).message.id, receiptsOf(served)], [200, 1, completedCreate]);
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(refused.text), refusal);
  assert.deepEqual(upstream.wire(), [post1, post1, post1]);
});

// A reply that waits until the trace releases it, so a write is dispatched and unanswered while the trace acts.
function heldReplies() {
  let gate = Promise.withResolvers();
  return {
    reply: async () => { await gate.promise; return created(); },
    release: () => { gate.resolve(); gate = Promise.withResolvers(); },
  };
}

test("HTTP request pipelined behind a dispatched write is refused undispatched and the write keeps its receipt", { timeout: 30_000 }, async t => {
  const hold = heldReplies();
  const upstream = await upstreamFixture(t, hold.reply);
  const limit = 2048;
  const server = await mcpFixture(t, upstream, { maxRequestBodySize: limit, responseMode: "json" });
  const first = toolCall("plaky_create_item", createItem);
  const later = toolCall("plaky_create_item", createItem, { id: 2 });
  const chunkedOverLimit = rawRequest(server, later, { "content-length": undefined, "transfer-encoding": "chunked" })
    .replace(later.body, `${Buffer.byteLength(later.body).toString(16)}\r\n${later.body}\r\n${(limit + 1).toString(16)}\r\n${" ".repeat(limit + 1)}\r\n0\r\n\r\n`);
  const cases = [
    ["a second write", rawRequest(server, later), 400],
    ["a chunked body over the limit", chunkedOverLimit, 400],
    ["a wrong bearer", rawRequest(server, later, { authorization: "Bearer " + token + "x" }), 400],
    ["another route", rawRequest(server, later).replace(server.path, server.path + "/other"), 400],
    ["a foreign Host", rawRequest(server, later, { host: "plaky.example" }), 400],
    ["TRACE", `TRACE ${server.path} HTTP/1.1\r\nhost: 127.0.0.1:${server.port}\r\n\r\n`, 400],
    ["an unsupported Expect", rawRequest(server, later, { expect: "fixture" }), 417],
  ];
  for (const [index, [label, second, status]] of cases.entries()) {
    const connection = rawConnection(t, server);
    connection.write(rawRequest(server, first));
    await upstream.arrived(index + 1);
    connection.write(second);
    await settled();
    hold.release();
    const [served, refused, ...rest] = await connection.closed;
    assert.deepEqual([served?.status, served && decode(served).message.id], [200, 1], label);
    assert.deepEqual(receiptsOf(served), completedCreate, label);
    assert.deepEqual([refused?.status, refused?.connection, rest.length], [status, "close", 0], label);
    if (status === 400) assert.deepEqual(JSON.parse(refused.text), refusal, label);
    assert.doesNotMatch(refused.text, /"receipts"|completed/, label);
    assert.equal(upstream.requests.length, index + 1, label);
  }
  assert.deepEqual(upstream.wire(), cases.map(() => "POST /v1/public/spaces/1/boards/2/items"));
});

test("HTTP write pipelined behind a response that closes the connection is never dispatched", { timeout: 30_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const limit = 2048;
  // The verifier holds the first request of a connection, so its closing response is still owed while the write
  // behind it is parsed and, were it served, verified and dispatched.
  const gates = [];
  let consulted = 0;
  const server = await mcpFixture(t, upstream, { maxRequestBodySize: limit, responseMode: "json", authToken: undefined,
    tokenVerifier: async value => {
      consulted++;
      await gates.shift()?.promise;
      return value === token ? { token: value, clientId: "formal-http", scopes: [] } : undefined;
    } });
  const call = toolCall("plaky_create_item", createItem);
  const write = rawRequest(server, call);
  const overLimit = rawRequest(server, call, { "content-length": undefined, "transfer-encoding": "chunked" })
    .replace(call.body, `${Buffer.byteLength(call.body).toString(16)}\r\n${call.body}\r\n${(limit + 1).toString(16)}\r\n${" ".repeat(limit + 1)}\r\n0\r\n\r\n`);
  for (const [label, ahead, status, held] of [
    ["a chunked body over the limit", overLimit, 413, true],
    ["an unsupported Expect", rawRequest(server, call, { expect: "fixture" }), 417, false],
  ]) {
    const gate = Promise.withResolvers();
    if (held) gates.push(gate);
    consulted = 0;
    const connection = rawConnection(t, server);
    connection.write(ahead + write);
    await settled();
    gate.resolve();
    const [closing, ...rest] = await connection.closed;
    assert.deepEqual([closing?.status, closing?.connection, rest.length], [status, "close", 0], label);
    await settled();
    assert.deepEqual(upstream.wire(), [], label);
    // The write behind is refused before any check: authentication is consulted for the request ahead of it
    // alone, and an unsupported Expect is answered before authentication.
    assert.equal(consulted, held ? 1 : 0, label);
  }
  assert.deepEqual((await result(server, call)).structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), ["POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP refusal keeps an admitted caller's connection claimed until its body is discarded and closes any other at once", { timeout: 30_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const limit = 2048;
  const consulted = [];
  const server = await mcpFixture(t, upstream, { maxRequestBodySize: limit, responseMode: "json", authToken: undefined,
    tokenVerifier: async value => {
      consulted.push(value === token);
      return value === token ? { token: value, clientId: "formal-http", scopes: [] } : undefined;
    } });
  const timers = () => process.getActiveResourcesInfo().filter(kind => kind === "Timeout").length;
  const atStart = timers();
  const call = toolCall("plaky_create_item", createItem);
  const behind = rawRequest(server, toolCall("plaky_create_item", createItem, { id: 2 }));
  // A complete, valid create padded with JSON whitespace to twice the limit. `head` is the request line and
  // headers; the body follows in two parts so the trace can look at the connection between them.
  const body = call.body + " ".repeat(2 * limit - Buffer.byteLength(call.body));
  const head = headers => rawRequest(server, { ...call, body: "" }, headers);
  const declared = { "content-length": Buffer.byteLength(body) };
  const chunked = { "content-length": undefined, "transfer-encoding": "chunked" };
  const chunk = text => `${Buffer.byteLength(text).toString(16)}\r\n${text}\r\n`;
  // The same create within the limit, refused for its media type or its method while half of it is still unsent.
  const within = call.body + " ".repeat(limit - Buffer.byteLength(call.body));
  const fits = { "content-length": Buffer.byteLength(within) };
  const other = (method, headers) => head({ ...fits, ...headers }).replace(/^POST /, method + " ");
  const wrongType = { "content-type": "text/plain" };
  for (const [status, label, first, rest, discarded, verified] of [
    [413, "a declared body, authenticated", head(declared) + body.slice(0, 1024), body.slice(1024), true, [true]],
    [413, "a chunked body, authenticated", head(chunked) + chunk(body.slice(0, limit + 1)), chunk(body.slice(limit + 1)) + "0\r\n\r\n", true, [true]],
    [413, "a declared body, wrong bearer", head({ ...declared, authorization: "Bearer " + token + "x" }) + body.slice(0, 1024), body.slice(1024), false, [false]],
    [413, "a declared body, no bearer", head({ ...declared, authorization: undefined }) + body.slice(0, 1024), body.slice(1024), false, []],
    [413, "a declared body, foreign Origin", head({ ...declared, origin: "https://plaky.example" }) + body.slice(0, 1024), body.slice(1024), false, []],
    [415, "another media type, authenticated", other("POST", wrongType) + within.slice(0, 1024), within.slice(1024), true, [true]],
    ...["PUT", "PATCH", "DELETE", "OPTIONS"].map(method =>
      [405, "method " + method + ", authenticated", other(method, {}) + within.slice(0, 1024), within.slice(1024), true, [true]]),
    [401, "another media type, no bearer", other("POST", { ...wrongType, authorization: undefined }) + within.slice(0, 1024), within.slice(1024), false, []],
    [401, "method PUT, wrong bearer", other("PUT", { authorization: "Bearer " + token + "x" }) + within.slice(0, 1024), within.slice(1024), false, [false]],
    [403, "method DELETE, foreign Origin", other("DELETE", { origin: "https://plaky.example" }) + within.slice(0, 1024), within.slice(1024), false, []],
  ]) {
    consulted.length = 0;
    const connection = rawConnection(t, server);
    connection.write(first);
    const [refused] = await connection.responses(1);
    assert.deepEqual([refused?.status, refused?.connection], [status, "close"], label);
    if (status === 413) assert.deepEqual(JSON.parse(refused.text), { error: "Payload too large" }, label);
    // The caller has its answer while the rest of its body is still unsent. Only an authenticated caller's
    // connection stays open to have that body read and dropped.
    const state = await Promise.race([connection.closed.then(() => "closed"), settled().then(() => "open")]);
    assert.equal(state, discarded ? "open" : "closed", label);
    // The rest of the body, and a write behind it in the same bytes. The connection closes when the body ends,
    // and the write behind is refused before any check or never read.
    connection.write(rest + behind);
    const [, ...later] = await connection.closed;
    assert.deepEqual(later.map(response => [response.status, JSON.parse(response.text)]), later.map(() => [400, refusal]), label);
    await settled();
    assert.deepEqual(consulted, verified, label);
    assert.deepEqual(upstream.wire(), [], label);
  }

  // A response to HEAD has no body to write, and its headers are sent at once all the same.
  const headOnly = rawConnection(t, server);
  headOnly.write(head(declared).replace(/^POST /, "HEAD ") + body.slice(0, 1024));
  await settled();
  assert.match(headOnly.text(), /^HTTP\/1\.1 413 [^]*\r\n\r\n$/);
  assert.equal(await Promise.race([headOnly.closed.then(() => "closed"), settled().then(() => "open")]), "open");
  headOnly.write(body.slice(1024));
  await headOnly.closed;
  assert.equal(headOnly.text().match(/HTTP\/1\.1 /g).length, 1);

  // A caller that leaves while its body is being discarded takes the discard's timer with it.
  // The listener sees the callers above close a moment after they do, and their timers go with them.
  await settled();
  const idle = timers();
  assert.equal(idle, atStart);
  const leaving = rawConnection(t, server);
  leaving.write(head(declared) + body.slice(0, 1024));
  await leaving.responses(1);
  assert.equal(timers(), idle + 1);
  leaving.socket.destroy();
  await settled();
  assert.equal(timers(), idle);

  // Malformed bytes in a body that is being discarded: the 413 already written stays the only answer.
  const connection = rawConnection(t, server);
  connection.write(head(chunked) + chunk(body.slice(0, limit + 1)));
  await connection.responses(1);
  await settled();
  const answered = connection.bytes();
  connection.write("zz\r\n" + behind);
  assert.deepEqual((await connection.closed).map(response => response.status), [413]);
  assert.equal(connection.bytes(), answered);
  assert.deepEqual(upstream.wire(), []);

  assert.deepEqual((await result(server, call)).structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), ["POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP write whose caller left while its token verifier was pending is never dispatched, whatever the verifier does then", { timeout: 30_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const call = toolCall("plaky_create_item", createItem);
  for (const [label, settle] of [
    ["the verifier admits the caller after it left", ({ resolve }) => resolve({ token, clientId: "formal-http", scopes: [] })],
    ["the verifier rejects after the caller left", ({ reject }) => reject(new Error("late"))],
    ["the verifier refuses after the caller left", ({ resolve }) => resolve(undefined)],
    ["the verifier never settles", () => undefined],
  ]) {
    const pending = Promise.withResolvers();
    const asked = Promise.withResolvers();
    const server = await mcpFixture(t, upstream, { responseMode: "json", authToken: undefined,
      tokenVerifier: () => { asked.resolve(); return pending.promise; } });
    const connection = rawConnection(t, server);
    connection.write(rawRequest(server, call));
    await asked.promise;
    connection.socket.destroy();
    await settled();
    settle(pending);
    await settled();
    assert.deepEqual(upstream.wire(), [], label);
    // The exchange ended with its caller, so shutdown has nothing to wait for.
    const started = performance.now();
    await server.close();
    assert.ok(performance.now() - started < MCP_HTTP_SHUTDOWN_GRACE_MS / 2, label);
  }
});

test("HTTP disconnect is still observed behind a refused request whose body is unread", { timeout: 30_000 }, async t => {
  const upstream = await upstreamFixture(t, entry => entry.method === "GET" ? HOLD : created());
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const size = 1 << 20;
  const connection = rawConnection(t, server);
  connection.write(rawRequest(server, workflow("items.create", { space: "Space", board: "Board", body: {} })) +
    rawRequest(server, { ...toolCall("plaky_create_item", createItem, { id: 2 }), body: "x".repeat(size) }));
  const held = await upstream.seen(entry => entry.method === "GET");
  connection.socket.destroy();
  await held.aborted;
  const sentinel = await result(server, toolCall("plaky_create_item", createItem, { id: 3 }));
  assert.deepEqual(sentinel.structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), ["GET /v1/public/spaces", "POST /v1/public/spaces/1/boards/2/items"]);
});

// What a caller can leave behind a request in flight that would keep the listener from noticing that it has gone:
// bytes that are never read, more refusals than one connection may queue, and a message that ends early.
const leftBehind = server => {
  const call = { ...toolCall("plaky_create_item", createItem, { id: 2 }), body: "x".repeat(1 << 20) };
  const refused = rawRequest(server, call);
  const expecting = rawRequest(server, call, { expect: "x" });
  const small = rawRequest(server, { ...call, body: "" });
  return [
    ["a refused expectation with an unread body", expecting],
    ["a refused expectation with half its body", expecting.slice(0, expecting.length / 2)],
    ["400 refused requests", small.repeat(400)],
    ["5000 refused requests", small.repeat(5000)],
    ["5000 refused requests of the least size", "POST / HTTP/1.1\r\nhost: x\r\ncontent-length: 0\r\n\r\n".repeat(5000)],
    ["a refused request with half its body", refused.slice(0, refused.length / 2)],
    ["part of a request line", "POST "],
    ["part of the headers of a request", small.slice(0, 40)],
  ];
};

test("HTTP disconnect is observed, and a connected caller answered, behind whatever the caller pipelined", { timeout: 60_000 }, async t => {
  const hold = heldReplies();
  let leaving = true;
  const upstream = await upstreamFixture(t, entry => leaving ? HOLD : hold.reply(entry));
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const call = workflow("items.bulkUpdate", { spaceId: "1", boardId: "2", updates: ["100", "101"].map(itemId => ({ itemId, body: { Status: "Done" } })) });
  for (const leave of ["destroy", "end"]) {
    for (const [label, behind] of leftBehind(server)) {
      const before = upstream.requests.length;
      const connection = rawConnection(t, server);
      connection.write(rawRequest(server, call));
      const held = await upstream.arrived(before + 1);
      connection.write(behind);
      await settled();
      assert.equal(connection.bytes(), 0, label);
      connection.socket[leave]();
      const observed = await Promise.race([held.aborted.then(() => true), new Promise(resolve => setTimeout(resolve, 2_000, false))]);
      assert.equal(observed, true, `${label}: ${leave}`);
      await settled();
      assert.equal(upstream.requests.length, before + 1, `${label}: ${leave}`);
    }
  }
  leaving = false;
  for (const [label, behind] of leftBehind(server)) {
    const before = upstream.requests.length;
    const connection = rawConnection(t, server);
    connection.write(rawRequest(server, toolCall("plaky_create_item", createItem)));
    await upstream.arrived(before + 1);
    connection.write(behind);
    await settled();
    assert.deepEqual([connection.bytes(), connection.socket.readyState], [0, "open"], label);
    hold.release();
    const [served] = await connection.responses(1);
    assert.equal(served?.status, 200, label);
    assert.deepEqual(receiptsOf(served), completedCreate, label);
    assert.equal(upstream.requests.length, before + 1, label);
    connection.socket.destroy();
  }
  // One refusal a connection, however many requests follow, and what follows it is not parsed: bytes that are no
  // request would end the connection before the refusal is sent.
  for (const [label, parts] of [
    ["many requests", [rawRequest(server, { ...toolCall("plaky_create_item", createItem), body: "" }).repeat(400)]],
    ["bytes that are not a request", [rawRequest(server, toolCall("plaky_create_item", createItem)), "NOT HTTP\r\n\r\n"]],
  ]) {
    const before = upstream.requests.length;
    const connection = rawConnection(t, server);
    connection.write(rawRequest(server, toolCall("plaky_create_item", createItem)));
    await upstream.arrived(before + 1);
    for (const part of parts) {
      connection.write(part);
      await settled();
    }
    hold.release();
    const responses = await connection.closed;
    assert.deepEqual(responses.map(response => response.status), [200, 400], label);
    assert.deepEqual(receiptsOf(responses[0]), completedCreate, label);
    assert.equal(upstream.requests.length, before + 1, label);
  }
});

test("HTTP bytes already written to a caller are still flushed when its side ends inside another message", { timeout: 30_000 }, async t => {
  const data = Array.from({ length: 100 }, (_, index) => ({ id: index + 1, title: "x".repeat(5_000) }));
  const upstream = await upstreamFixture(t, () => ({ status: 200, body: { data, hasMore: false } }));
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  let exchange;
  const started = message => { if (message.socket.localPort === server.port) exchange = message; };
  subscribe("http.server.request.start", started);
  t.after(() => unsubscribe("http.server.request.start", started));
  const call = rawRequest(server, toolCall("plaky_list_items", { spaceId: 1, boardId: 2, includeRaw: true }));
  // The first row is the caller's side ending between messages, which node:http handles by itself.
  for (const behind of ["", "POST "]) {
    const connection = rawConnection(t, server, { allowHalfOpen: true });
    connection.socket.pause();
    // The caller reads nothing, so one of these responses cannot leave the listener's socket.
    for (let owed = false, sent = 0; !owed; sent += 1) {
      assert.ok(sent < 40, "the socket never filled");
      const before = upstream.requests.length;
      connection.write(call);
      await upstream.arrived(before + 1);
      await settled();
      owed = exchange.socket.writableLength > 0;
    }
    const written = exchange.socket.bytesWritten;
    if (behind) connection.write(behind);
    connection.socket.end();
    await settled();
    connection.socket.resume();
    await connection.closed;
    assert.equal(connection.bytes(), written, behind);
  }
});

test("HTTP malformed bytes behind a dispatched write do not cost the write its receipt", { timeout: 30_000 }, async t => {
  const hold = heldReplies();
  const upstream = await upstreamFixture(t, hold.reply);
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const call = toolCall("plaky_create_item", createItem);
  const badChunk = rawRequest(server, call, { "content-length": undefined, "transfer-encoding": "chunked" }).replace(call.body, "zz\r\n");
  for (const [index, [label, garbage, refusals]] of [
    ["bytes that are not a request", "NOT HTTP\r\n\r\n", 0],
    ["a request with a malformed chunk size", badChunk, 1],
  ].entries()) {
    const connection = rawConnection(t, server);
    connection.write(rawRequest(server, call));
    await upstream.arrived(index + 1);
    connection.write(garbage);
    await settled();
    assert.deepEqual([connection.bytes(), connection.socket.readyState], [0, "open"], label);
    hold.release();
    const [served, ...rest] = await connection.closed;
    assert.equal(served?.status, 200, label);
    assert.deepEqual(receiptsOf(served), completedCreate, label);
    assert.deepEqual(rest.map(response => [response.status, JSON.parse(response.text)]), Array(refusals).fill([400, refusal]), label);
    assert.equal(upstream.requests.length, index + 1, label);
  }
});

// Closing a socket that still receives resets it, and the reset discards what its caller has not read yet. The caller
// here reads nothing until it has sent everything.
test("HTTP caller still sending when its write completes reads the receipt, and one that was not admitted is closed at once", { timeout: 60_000 }, async t => {
  const hold = heldReplies();
  const upstream = await upstreamFixture(t, hold.reply);
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const call = toolCall("plaky_create_item", createItem);
  const block = Buffer.alloc(1024 * 1024, "x");
  const total = 24 * block.length;
  const behind = rawRequest(server, { ...call, body: "" }, { "content-length": String(total) });
  const badChunk = rawRequest(server, { ...call, body: "zz\r\n" }, { "content-length": undefined, "transfer-encoding": "chunked" });
  // Sends in steps that wait for the socket to take them. Resolves to the number of blocks it took.
  const send = async (socket, from, to) => {
    for (let sent = from; sent < to; sent++) {
      if (socket.destroyed) return sent;
      if (!socket.write(block)) {
        await new Promise(resolve => { socket.once("drain", resolve); socket.once("close", resolve); });
      }
    }
    return socket.destroyed ? -1 : to;
  };
  const start = (target, text) => {
    const socket = connect({ port: target.port, host: "127.0.0.1" });
    socket.pause();
    socket.on("error", () => undefined);
    t.after(() => socket.destroy());
    socket.write(text);
    return socket;
  };
  const read = socket => new Promise(resolve => {
    const parts = [];
    socket.on("data", part => parts.push(part)).on("close", () => resolve(wireResponses(Buffer.concat(parts)))).resume();
  });
  for (const [index, [label, headers, rest]] of [
    ["a request body", {}, behind],
    ["a request body behind a call that closes the connection", { connection: "close" }, behind],
    ["bytes that are not a request", {}, "NOT HTTP\r\n\r\n"],
    ["bytes that are not a request behind a call that closes the connection", { connection: "close" }, "NOT HTTP\r\n\r\n"],
    ["a request with a malformed chunk size", {}, badChunk],
  ].entries()) {
    const socket = start(server, rawRequest(server, call, headers));
    await upstream.arrived(index + 1);
    socket.write(rest);
    assert.equal(await send(socket, 0, 2), 2, label);
    hold.release();
    await settled();
    assert.equal(await send(socket, 2, 24), 24, label);
    const [served] = await read(socket);
    assert.equal(served?.status, 200, label);
    assert.deepEqual(receiptsOf(served), completedCreate, label);
    assert.equal(upstream.requests.length, index + 1, label);
  }

  for (const rest of [behind, "NOT HTTP\r\n\r\n"]) {
    const verdict = Promise.withResolvers();
    const asked = Promise.withResolvers();
    const guarded = await mcpFixture(t, upstream, { authToken: undefined, tokenVerifier: () => { asked.resolve(); return verdict.promise; } });
    const socket = start(guarded, rawRequest(guarded, call));
    await asked.promise;
    socket.write(rest);
    await settled();
    verdict.resolve(undefined);
    await settled();
    assert.notEqual(await send(socket, 0, 24), 24, rest.slice(0, 8));
  }
  assert.equal(upstream.requests.length, 5);
});

test("HTTP requests that each follow the previous response on one connection are all served", { timeout: 30_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const connection = rawConnection(t, server);
  for (const id of [1, 2, 3]) {
    connection.write(rawRequest(server, toolCall("plaky_create_item", createItem, { id })));
    const responses = await connection.responses(id);
    assert.equal(responses.length, id);
    assert.deepEqual([responses[id - 1].status, decode(responses[id - 1]).message.id, receiptsOf(responses[id - 1])], [200, id, completedCreate]);
    assert.equal(upstream.requests.length, id);
  }
  assert.equal(connection.socket.readyState, "open");
});

test("HTTP pipelined CONNECT is observed as a disconnect and no later write is dispatched", { timeout: 30_000 }, async t => {
  const fields = id => `PATCH /v1/public/spaces/1/boards/2/items/${id}/fields`;
  const upstream = await upstreamFixture(t, entry =>
    entry.method === "PATCH" ? entry.path.includes("/items/101/") ? HOLD : { status: 200, body: {} } : created());
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const updates = ["100", "101", "102"].map(itemId => ({ itemId, body: { Status: "Done" } }));
  const connection = rawConnection(t, server);
  connection.write(rawRequest(server, workflow("items.bulkUpdate", { spaceId: "1", boardId: "2", updates })));
  const held = await upstream.seen(entry => entry.path.includes("/items/101/"));
  connection.write("CONNECT plaky.example:443 HTTP/1.1\r\nhost: plaky.example:443\r\n\r\n");
  await held.aborted;
  assert.deepEqual(await connection.closed, []);
  const sentinel = await result(server, toolCall("plaky_create_item", createItem, { id: 2 }));
  assert.deepEqual(sentinel.structuredContent.receipts, completedCreate);
  assert.deepEqual(upstream.wire(), [fields(100), fields(101), "POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP shutdown delivers the receipt of a dispatched write to a caller that is still connected", { timeout: 30_000 }, async t => {
  const hold = heldReplies();
  const upstream = await upstreamFixture(t, hold.reply);
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const pending = open(server, toolCall("plaky_create_item", createItem));
  await upstream.arrived(1);
  let closed = false;
  const closing = server.close().then(() => { closed = true; });
  await settled();
  assert.equal(closed, false);
  await assert.rejects(post(server, toolCall("plaky_create_item", createItem, { id: 2 })));
  hold.release();
  const response = await pending.response;
  assert.equal(response.status, 200);
  assert.deepEqual(receiptsOf(response), completedCreate);
  await closing;
  assert.deepEqual(upstream.wire(), ["POST /v1/public/spaces/1/boards/2/items"]);
});

test("HTTP shutdown grace expiry is observed as a disconnect and no later write is dispatched", { timeout: 30_000 }, async t => {
  const fields = id => `PATCH /v1/public/spaces/1/boards/2/items/${id}/fields`;
  const upstream = await upstreamFixture(t, entry =>
    entry.method === "PATCH" && entry.path.includes("/items/101/") ? HOLD : { status: 200, body: {} });
  const server = await mcpFixture(t, upstream, { responseMode: "json" });
  const updates = ["100", "101", "102"].map(itemId => ({ itemId, body: { Status: "Done" } }));
  const pending = open(server, workflow("items.bulkUpdate", { spaceId: "1", boardId: "2", updates }));
  const outcome = pending.response.then(() => "response", () => "disconnected");
  const held = await upstream.seen(entry => entry.path.includes("/items/101/"));
  let aborted = false;
  void held.aborted.then(() => { aborted = true; });

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let closed = false;
  const closing = server.close().then(() => { closed = true; });
  t.mock.timers.tick(MCP_HTTP_SHUTDOWN_GRACE_MS - 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([closed, aborted], [false, false]);
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  await closing;
  await held.aborted;
  assert.equal(await outcome, "disconnected");
  await settled();
  assert.deepEqual(upstream.wire(), [fields(100), fields(101)]);
});

test("HTTP json, sse and auto responses deliver the same completed, rejected and ambiguous receipts", { timeout: 20_000 }, async t => {
  const replies = [];
  const upstream = await upstreamFixture(t, () => replies.shift());
  const outcomes = {};
  for (const responseMode of ["json", "sse", "auto"]) {
    const server = await mcpFixture(t, upstream, { responseMode });
    const type = responseMode === "sse" ? "text/event-stream" : "application/json";
    const exchange = async (call, ...upstreamReplies) => {
      replies.push(...upstreamReplies);
      const before = upstream.requests.length;
      const response = await post(server, call);
      assert.equal(response.status, 200, response.text);
      assert.ok(response.type.startsWith(call.streams && responseMode === "auto" ? "text/event-stream" : type), responseMode + " " + response.type);
      assert.equal(upstream.requests.length - before, upstreamReplies.length, responseMode);
      return { ...decode(response), type: response.type };
    };
    const call = toolCall("plaky_create_item", createItem);
    const completed = (await exchange(call, created())).message.result;
    assert.notEqual(completed.isError, true);
    assert.deepEqual(completed.structuredContent.receipts, completedCreate);
    assert.equal(JSON.parse(completed.content[0].text).receipts[0].targetIds.itemId, createdId);

    const rejected = (await exchange(call, { status: 400, body: { message: "Rejected" } })).message.result;
    const ambiguous = (await exchange(call, { status: 202, body: {} })).message.result;
    for (const [failure, status, mayHaveCommitted] of [[rejected, "failed", false], [ambiguous, "ambiguous", true]]) {
      assert.equal(failure.isError, true);
      const { error } = failure.structuredContent;
      assert.deepEqual([error.attempted, error.mayHaveCommitted, error.retryable], [true, mayHaveCommitted, false]);
      assert.deepEqual(error.receipts.map(receipt => [receipt.index, receipt.status, receipt.attempted, receipt.mayHaveCommitted]),
        [[0, status, true, mayHaveCommitted]]);
      assert.deepEqual(JSON.parse(failure.content[0].text).error.receipts, error.receipts);
    }

    const updates = ["100", "101", "102"].map(itemId => ({ itemId, body: { Status: "Done" } }));
    const bulk = { ...workflow("items.bulkUpdate", { spaceId: "1", boardId: "2", updates }, { progressToken: "formal" }), streams: true };
    const stopped = await exchange(bulk, { status: 200, body: {} }, { status: 429, body: {} });
    assert.equal(stopped.notifications.length, responseMode === "json" ? 0 : 1);
    const partial = stopped.message.result;
    assert.equal(partial.isError, true);
    assert.equal(partial.structuredContent.error.retryable, false);
    assert.deepEqual(partial.structuredContent.error.receipts.map(receipt => [receipt.index, receipt.targetIds.itemId, receipt.status]),
      [[0, "100", "completed"], [1, "101", "ambiguous"], [2, "102", "planned"]]);
    outcomes[responseMode] = [completed, rejected, ambiguous, partial].map(value => value.structuredContent);
  }
  assert.deepEqual(outcomes.sse, outcomes.json);
  assert.deepEqual(outcomes.auto, outcomes.json);
});

test("HTTP skills and documentation resources send no upstream request", { timeout: 15_000 }, async t => {
  const upstream = await upstreamFixture(t);
  const server = await mcpFixture(t, upstream, { scopes: ["read", "write", "destructive"] });
  const client = new Client({ name: "formal-http", version: "1" }, { versionNegotiation: { mode: { pin: revision } } });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: { authorization: "Bearer " + token } },
  }));
  const skills = new SkillsClient(client);
  const { skills: catalog } = await skills.list();
  assert.equal(catalog.length, 2);
  for (const skill of catalog) {
    assert.deepEqual((await skills.get(skill.uri)).skill, skill);
    assert.equal((await skills.read(skill)).verified, true);
  }
  const { resources } = await client.listResources();
  assert.ok(resources.some(resource => resource.uri === "plaky://docs/index"));
  for (const { uri } of resources) assert.ok((await client.readResource({ uri })).contents.length > 0, uri);
  assert.ok((await client.listResourceTemplates()).resourceTemplates.length > 0);
  const docs = await client.callTool({ name: "plaky_search_docs", arguments: { query: "receipts", limit: 3 } });
  assert.ok(docs.structuredContent.hits.length > 0);
  assert.deepEqual(upstream.wire(), []);
});
