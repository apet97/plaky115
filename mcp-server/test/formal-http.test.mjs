// Coupled traces for the MutationReceipts model over the loopback MCP HTTP listener.
// scripts/verify-formal.mjs binds these exact titles. The Plaky upstream is a local fixture.
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { startPlakyHttpServer } from "../esm/server/index.js";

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
    req.resume().on("end", () => {
      const answer = reply(entry);
      if (answer !== HOLD) res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    wire: () => requests.map(entry => entry.method + " " + entry.path),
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
  return `POST ${server.path} HTTP/1.1\r\n${Object.entries(all).map(([key, value]) => `${key}: ${value}\r\n`).join("")}\r\n${call.body}`;
}

function pipelined(server, text) {
  return new Promise((resolve, reject) => {
    const socket = connect(server.port, "127.0.0.1", () => socket.write(text));
    const parts = [];
    socket.on("data", part => parts.push(part));
    socket.on("error", reject);
    socket.on("close", () => {
      const responses = [];
      let rest = Buffer.concat(parts).toString("latin1");
      while (rest.length > 0) {
        const split = rest.indexOf("\r\n\r\n");
        const [statusLine, ...lines] = rest.slice(0, split).split("\r\n");
        const headers = Object.fromEntries(lines.map(line => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
        rest = rest.slice(split + 4);
        let text = "";
        if (headers["transfer-encoding"] === "chunked") {
          for (;;) {
            const end = rest.indexOf("\r\n");
            const size = Number.parseInt(rest.slice(0, end), 16);
            text += rest.slice(end + 2, end + 2 + size);
            rest = rest.slice(end + 2 + size + 2);
            if (size === 0) break;
          }
        } else {
          const size = Number(headers["content-length"] ?? 0);
          text = rest.slice(0, size);
          rest = rest.slice(size);
        }
        responses.push({ status: Number(statusLine.split(" ")[1]), type: headers["content-type"] ?? "", text });
      }
      resolve(responses);
    });
  });
}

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
  const [first, rejected, ...rest] = await pipelined(server, rawRequest(server, call) + rawRequest(server, tooLarge, { connection: "close" }));
  assert.deepEqual(rest, []);
  assert.equal(first.status, 200);
  assert.deepEqual(decode(first).message.result.structuredContent.receipts, completedCreate);
  assert.equal(rejected.status, 400);
  assert.deepEqual(JSON.parse(rejected.text), { error: "Pipelined requests are not supported" });
  assert.deepEqual(upstream.wire(), [post1, post1]);

  const both = await pipelined(server, rawRequest(server, call) + rawRequest(server, second, { connection: "close" }));
  const [served, refused, ...others] = both;
  assert.deepEqual(others, []);
  assert.deepEqual([served.status, decode(served).message.id, decode(served).message.result.structuredContent.receipts], [200, 1, completedCreate]);
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(refused.text), { error: "Pipelined requests are not supported" });
  assert.deepEqual(upstream.wire(), [post1, post1, post1]);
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
