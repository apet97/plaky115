// A request refused while its body is still arriving, over the limit or for any other reason, must reach a caller
// that is still uploading. Closing the socket under an upload resets the connection, and the reset can overtake
// the response. Every exchange here uses a real client over a real loopback socket, and the Plaky upstream is a
// local fixture.
import assert from "node:assert/strict";
import { createServer, request as nodeRequest } from "node:http";
import { connect as openSocket } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createPlakyHttpHandler, startPlakyHttpServer, DEFAULT_MCP_HTTP_MAX_BODY_BYTES } from "../esm/server/index.js";
import { MCP_HTTP_REFUSED_BODY_DISCARD_BYTES, MCP_HTTP_REFUSED_BODY_DISCARD_MS } from "../esm/server/http.js";

const apiKey = "body-limit-plaky-fixture-key";
const token = "body-limit-bearer-fixture-value";
const revision = "2026-07-28";
const MiB = 1024 * 1024;
// The reported race lost five answers in six. Twelve attempts per client and body shape would pass by chance
// about once in two billion runs at that rate.
const ATTEMPTS = 12;
const refusal = '{"error":"Payload too large"}';
const rpcError = (code, message) => JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null });
const mediaType = rpcError(-32000, "Unsupported Media Type: Content-Type must be application/json");
const notAllowed = rpcError(-32000, "Method not allowed.");

// A complete, valid write. JSON allows trailing whitespace, so a listener that admitted the padded body would
// dispatch it and the fixture upstream would see a POST.
const write = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
  name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} },
  _meta: {
    "io.modelcontextprotocol/protocolVersion": revision,
    "io.modelcontextprotocol/clientInfo": { name: "body-limit", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  },
} });
const callHeaders = {
  authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
  "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": "plaky_create_item",
};
const padded = size => Buffer.concat([Buffer.from(write), Buffer.alloc(size - Buffer.byteLength(write), 0x20)]);

async function fixture(t, extra = {}) {
  const requests = [];
  const upstream = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    req.resume().on("end", () => res.writeHead(201, { "content-type": "application/json" }).end('{"id":7}'));
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const server = await startPlakyHttpServer({
    apiKey, authToken: token, mode: "all", scopes: ["read", "write"], responseMode: "json",
    serverURL: `http://127.0.0.1:${upstream.address().port}`, host: "127.0.0.1", port: 0, ...extra,
  });
  t.after(server.close);
  return { server, requests, upstreamUrl: `http://127.0.0.1:${upstream.address().port}` };
}

// Each client reports what a caller would see: the status and body, or the transport error code.
const failure = error => ({ error: error.cause?.code ?? error.code ?? error.message });

// A request differs from the valid write in its method, in its headers (undefined removes one) or in its first bytes.
const headersOf = request => Object.fromEntries(Object.entries({ ...callHeaders, ...request.headers }).filter(([, value]) => value !== undefined));
const methodOf = request => request.method ?? "POST";
const headOf = request => Buffer.from(request.body ?? write);
const answerOf = async response => ({
  status: response.status, connection: response.headers.get("connection"), allow: response.headers.get("allow"), text: await response.text(),
});

async function fetchDeclared(server, size, request = {}) {
  const body = Buffer.concat([headOf(request), Buffer.alloc(size - headOf(request).length, 0x20)]);
  try {
    return await answerOf(await fetch(server.url, { method: methodOf(request), headers: headersOf(request), body }));
  } catch (error) {
    return failure(error);
  }
}

async function fetchChunked(server, size, request = {}) {
  const head = headOf(request);
  const block = Buffer.alloc(64 * 1024, 0x20);
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (sent >= size) return controller.close();
      const part = sent === 0 ? head : block.subarray(0, Math.min(block.length, size - sent));
      sent += part.length;
      controller.enqueue(part);
    },
  });
  try {
    return await answerOf(await fetch(server.url, { method: methodOf(request), headers: headersOf(request), body, duplex: "half" }));
  } catch (error) {
    return failure(error);
  }
}

// node:http with backpressure. `sent` counts the bytes the client handed to its socket before the exchange ended.
function nodeHttp(server, size, framing, request = {}) {
  return new Promise(resolve => {
    const head = headOf(request);
    const block = Buffer.alloc(64 * 1024, 0x20);
    let sent = 0;
    let answer;
    const req = nodeRequest(server.url, { method: methodOf(request), agent: false, headers: {
      ...headersOf(request), ...(framing === "declared" ? { "content-length": size } : { "transfer-encoding": "chunked" }),
    } }, res => {
      const parts = [];
      res.on("data", part => parts.push(part));
      res.on("end", () => {
        answer = { status: res.statusCode, connection: res.headers.connection, allow: res.headers.allow ?? null, text: Buffer.concat(parts).toString() };
      });
      res.on("error", () => undefined);
    });
    req.on("error", error => { answer ??= failure(error); });
    req.on("close", () => resolve({ ...answer, sent }));
    const pump = () => {
      while (sent < size && !req.destroyed) {
        const part = sent === 0 ? head : block.subarray(0, Math.min(block.length, size - sent));
        sent += part.length;
        if (!req.write(part)) return req.once("drain", pump);
      }
      if (!req.destroyed) req.end();
    };
    pump();
  });
}

const clients = {
  "fetch, declared length": fetchDeclared,
  "fetch, chunked": fetchChunked,
  "node:http, declared length": (server, size, request) => nodeHttp(server, size, "declared", request),
  "node:http, chunked": (server, size, request) => nodeHttp(server, size, "chunked", request),
};

async function everyAttemptReads413(t, extra, sizes) {
  const { server, requests } = await fixture(t, extra);
  for (const size of sizes) {
    for (const [label, send] of Object.entries(clients)) {
      const seen = [];
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const outcome = await send(server, size);
        seen.push(outcome.status ?? outcome.error);
        if (outcome.status === 413) assert.deepEqual([outcome.connection, outcome.text], ["close", refusal], label);
      }
      assert.deepEqual(seen, Array(ATTEMPTS).fill(413), `${label}, ${size} bytes`);
      assert.deepEqual(requests, [], `${label}, ${size} bytes`);
    }
  }
  return { server, requests };
}

function rawHead(server, headers, method = "POST", path = server.path) {
  const all = { host: `127.0.0.1:${server.port}`, ...headers };
  const lines = Object.entries(all).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}\r\n`);
  return `${method} ${path} HTTP/1.1\r\n${lines.join("")}\r\n`;
}

// A sender that never looks at the response: it writes until the listener closes the connection.
function uploadUntilClosed(t, server, head) {
  const socket = openSocket(server.port, "127.0.0.1");
  t.after(() => socket.destroy());
  const block = Buffer.alloc(64 * 1024, 0x20);
  const done = Promise.withResolvers();
  let received = "";
  const pump = () => { while (socket.writable) if (!socket.write(block)) return socket.once("drain", pump); };
  socket.setEncoding("latin1");
  socket.on("connect", () => { socket.write(head); pump(); });
  socket.on("data", part => { received += part; });
  socket.on("error", () => undefined);
  socket.on("close", () => done.resolve({ text: received, written: socket.bytesWritten }));
  return done.promise;
}

function rawExchange(t, server, text) {
  const socket = openSocket(server.port, "127.0.0.1");
  t.after(() => socket.destroy());
  const closed = Promise.withResolvers();
  const answered = Promise.withResolvers();
  let received = "";
  socket.setEncoding("latin1");
  socket.on("connect", () => socket.write(text));
  socket.on("data", part => {
    received += part;
    if (received.includes("\r\n\r\n")) answered.resolve();
  });
  socket.on("error", () => undefined);
  socket.on("close", () => closed.resolve());
  const state = { socket, answered: answered.promise, closed: closed.promise, isClosed: false, text: () => received };
  void closed.promise.then(() => { state.isClosed = true; });
  return state;
}

const turns = async count => { for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve)); };

// The two tests that mock setTimeout run first. A discard still finishing from an earlier test would clear its
// real timer through the mock, and the uncleared timer would hold this process open for the full time bound.
test("the discard ends after its time bound when the caller stops sending", { timeout: 30_000 }, async t => {
  const { server, requests } = await fixture(t, { maxRequestBodySize: 2048 });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // One hundred bytes of a declared body that never arrives in full, or one open chunk of a body that never ends.
  const prefix = "x".repeat(100);
  const openChunk = `${(1024).toString(16)}\r\n${"x".repeat(1024)}\r\n`;
  const inLimit = { ...callHeaders, "content-length": 1024 };
  const chunked = { ...callHeaders, "transfer-encoding": "chunked" };
  for (const [label, status, ending, method, headers, sent] of [
    ["declared length over the limit", 413, refusal, "POST", { ...callHeaders, "content-length": 4096 }, prefix],
    // This chunked body is cut off after it passed the limit.
    ["chunked body over the limit", 413, refusal, "POST", chunked, `${(4096).toString(16)}\r\n${"x".repeat(4096)}\r\n`],
    ["text/plain, declared length", 415, mediaType, "POST", { ...inLimit, "content-type": "text/plain" }, prefix],
    ["text/plain, chunked", 415, mediaType, "POST", { ...chunked, "content-type": "text/plain" }, openChunk],
    ["no Content-Type", 415, mediaType, "POST", { ...inLimit, "content-type": undefined }, prefix],
    ["PUT", 405, notAllowed, "PUT", inLimit, prefix],
    ["DELETE, chunked", 405, notAllowed, "DELETE", chunked, openChunk],
    ["PATCH", 405, notAllowed, "PATCH", inLimit, prefix],
    ["OPTIONS", 405, notAllowed, "OPTIONS", inLimit, prefix],
  ]) {
    const exchange = rawExchange(t, server, rawHead(server, headers, method) + sent);
    await exchange.answered;
    assert.match(exchange.text(), new RegExp(`^HTTP/1\\.1 ${status} `), label);
    assert.match(exchange.text(), /\r\nconnection: close\r\n/i, label);
    assert.ok(exchange.text().includes(ending), `${label}: ${exchange.text()}`);
    await turns(20);
    assert.equal(exchange.isClosed, false, `${label}: the listener closed before its caller finished sending`);
    t.mock.timers.tick(MCP_HTTP_REFUSED_BODY_DISCARD_MS - 1);
    await turns(20);
    assert.equal(exchange.isClosed, false, `${label}: the listener closed before the time bound`);
    t.mock.timers.tick(1);
    await exchange.closed;
    assert.equal(exchange.text().match(/HTTP\/1\.1 /g).length, 1, label);
  }
  assert.deepEqual(requests, []);
});

test("a request refused before it is authenticated is answered without the listener waiting for its body", { timeout: 30_000 }, async t => {
  let verified = 0;
  const { server, requests } = await fixture(t, { maxRequestBodySize: 2048, authToken: undefined, tokenVerifier(value) {
    verified++;
    if (value === token + "-throws") throw new Error("fixture verifier failure");
    if (value === token + "-rejects") return Promise.reject(new Error("fixture verifier failure"));
    return Promise.resolve(value === token ? { token: value, clientId: "fixture", scopes: [] } : undefined);
  } });
  // With the timer mocked, a discard would hold the connection open until the test advanced the clock.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const over = { ...callHeaders, "content-length": 4096 };
  const within = { ...callHeaders, "content-length": 1024 };
  const wrong = "Bearer " + token + "x";
  const rounds = 4;
  for (let round = 0; round < rounds; round++) {
    for (const [label, status, headers, method = "POST", path = server.path] of [
      ["no bearer, declared over the limit", 413, { ...over, authorization: undefined }],
      ["wrong bearer, declared over the limit", 413, { ...over, authorization: wrong }],
      ["verifier throws, declared over the limit", 413, { ...over, authorization: `Bearer ${token}-throws` }],
      ["verifier rejects, declared over the limit", 413, { ...over, authorization: `Bearer ${token}-rejects` }],
      ["verifier throws", 401, { ...within, authorization: `Bearer ${token}-throws` }],
      ["verifier rejects", 401, { ...within, authorization: `Bearer ${token}-rejects` }],
      ["foreign Host, declared over the limit", 413, { ...over, host: "plaky.example" }],
      ["foreign Origin, declared over the limit", 413, { ...over, origin: "https://plaky.example" }],
      ["TRACE, declared over the limit", 413, over, "TRACE"],
      ["other route, declared over the limit", 404, over, "POST", "/other"],
      ["no bearer, chunked", 401, { ...callHeaders, authorization: undefined, "transfer-encoding": "chunked" }],
      // Every row below carries the valid bearer token unless it says otherwise, and its body is within the limit.
      ["other route", 404, within, "POST", "/other"],
      ["malformed Host", 403, { ...within, host: "exa_mple" }],
      ["foreign Host", 403, { ...within, host: "plaky.example" }],
      ["foreign Origin", 403, { ...within, origin: "https://plaky.example" }],
      ["Origin null", 403, { ...within, origin: "null" }],
      ["no bearer", 401, { ...within, authorization: undefined }],
      ["wrong bearer", 401, { ...within, authorization: wrong }],
      ["repeated Authorization", 401, { ...within, authorization: `Bearer ${token}\r\nauthorization: Bearer ${token}` }],
      ["TRACE", 405, within, "TRACE"],
      ["GET with a body", 400, within, "GET"],
      ["HEAD with a body", 400, within, "HEAD"],
      ["unsupported Expect", 417, { ...within, expect: "fixture" }],
    ]) {
      // One hundred bytes of a body that never completes, as a declared prefix or as an open chunk.
      const exchange = rawExchange(t, server, rawHead(server, headers, method, path) + (headers["transfer-encoding"] ? "1000\r\n" : "") + "x".repeat(100));
      await exchange.closed;
      assert.match(exchange.text(), new RegExp(`^HTTP/1\\.1 ${status} `), label);
      assert.match(exchange.text(), /\r\nconnection: close\r\n/i, label);
      assert.equal(exchange.text().match(/HTTP\/1\.1 /g).length, 1, label);
    }
  }
  assert.equal(verified, 6 * rounds, "only the six well-formed bearers that are not the token reach the verifier");
  assert.deepEqual(requests, []);
});

test("a caller that sends a body over the default limit reads the 413 on every attempt", { timeout: 120_000 }, async t => {
  const limit = DEFAULT_MCP_HTTP_MAX_BODY_BYTES;
  const { server, requests } = await everyAttemptReads413(t, {}, [limit + 1, limit + 1024, 5 * MiB, 8 * MiB]);
  // The listener is still serving, and a body exactly at the limit is admitted and dispatched once.
  const admitted = await fetchDeclared(server, limit);
  assert.equal(admitted.status, 200, admitted.text);
  assert.equal(JSON.parse(admitted.text).result.structuredContent.receipts[0].status, "completed");
  assert.deepEqual(requests, ["POST /v1/public/spaces/1/boards/2/items"]);
});

test("a caller that sends a body over a raised limit reads the 413 on every attempt", { timeout: 120_000 }, async t => {
  const limit = 8 * MiB;
  const { server, requests } = await everyAttemptReads413(t, { maxRequestBodySize: limit }, [limit + 1, 9 * MiB]);
  const admitted = await fetchDeclared(server, limit);
  assert.equal(admitted.status, 200, admitted.text);
  assert.deepEqual(requests, ["POST /v1/public/spaces/1/boards/2/items"]);
});

// The handler refuses these from the headers alone, so the answer is written while a 3 MiB body within the limit
// is still arriving.
const refusedEarly = [
  ["a text/plain body", 415, mediaType, { headers: { "content-type": "text/plain" } }],
  ["no Content-Type", 415, mediaType, { headers: { "content-type": undefined } }],
  ["PUT", 405, notAllowed, { method: "PUT" }],
  ["DELETE", 405, notAllowed, { method: "DELETE" }],
  ["PATCH", 405, notAllowed, { method: "PATCH" }],
  ["OPTIONS", 405, notAllowed, { method: "OPTIONS" }],
];

test("a caller refused for its method or media type while still uploading reads the status on every attempt", { timeout: 120_000 }, async t => {
  const { server, requests } = await fixture(t);
  for (const [label, status, text, request] of refusedEarly) {
    for (const [client, send] of Object.entries(clients)) {
      const seen = [];
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const outcome = await send(server, 3 * MiB, request);
        seen.push(outcome.status ?? outcome.error);
        if (outcome.status === status) {
          assert.deepEqual([outcome.connection, outcome.allow, outcome.text], ["close", status === 405 ? "POST" : null, text], `${label}: ${client}`);
        }
      }
      assert.deepEqual(seen, Array(ATTEMPTS).fill(status), `${label}: ${client}`);
    }
  }
  assert.deepEqual(requests, []);
  const admitted = await fetchDeclared(server, 3 * MiB);
  assert.equal(admitted.status, 200, admitted.text);
  assert.deepEqual(requests, ["POST /v1/public/spaces/1/boards/2/items"]);

  // In the unauthenticated loopback mode a caller with an allowed Host and Origin is admitted without a bearer.
  const anonymous = await fixture(t, { authToken: undefined, allowUnauthenticatedLocalhost: true });
  const seen = [];
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const outcome = await fetchDeclared(anonymous.server, 3 * MiB, { headers: { authorization: undefined, "content-type": "text/plain" } });
    seen.push(outcome.status ?? outcome.error);
  }
  assert.deepEqual(seen, Array(ATTEMPTS).fill(415), "unauthenticated loopback mode");
  assert.deepEqual(anonymous.requests, []);
});

test("a refusal that needs the body is answered after the whole body and keeps the connection", { timeout: 120_000 }, async t => {
  const { server, requests } = await fixture(t);
  const unknown = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "fixture/unknown", params: JSON.parse(write).params });
  for (const [label, status, request] of [
    ["invalid JSON", 400, { body: write.slice(0, -1) }],
    ["bytes after the message", 400, { body: write + "{}" }],
    ["not a JSON-RPC message", 400, { body: "{}" }],
    ["a batch", 400, { body: `[${write}]` }],
    ["missing MCP-Protocol-Version", 400, { headers: { "mcp-protocol-version": undefined } }],
    ["missing Mcp-Method", 400, { headers: { "mcp-method": undefined } }],
    ["Mcp-Name naming another tool", 400, { headers: { "mcp-name": "plaky_get_space" } }],
    ["unsupported protocol revision", 400, { headers: { "mcp-protocol-version": "2099-01-01" }, body: write.replace(revision, "2099-01-01") }],
    ["2025-era request", 400, { headers: { "mcp-protocol-version": undefined, "mcp-method": undefined, "mcp-name": undefined },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "plaky_create_item", arguments: {} } }) }],
    ["unknown JSON-RPC method", 404, { headers: { "mcp-method": "fixture/unknown", "mcp-name": undefined }, body: unknown }],
  ]) {
    // Sent with only the first hundred body bytes, the request is not answered: the refusal needs the rest.
    const partial = rawExchange(t, server, rawHead(server, { ...headersOf(request), "content-length": 3 * MiB }) + headOf(request).subarray(0, 100).toString("latin1"));
    await delay(100);
    assert.deepEqual([partial.text(), partial.isClosed], ["", false], label);
    partial.socket.destroy();
    for (const [client, send, connection] of [
      ["fetch", fetchDeclared, "keep-alive"],
      // node:http without an agent asks for the close itself.
      ["node:http", clients["node:http, declared length"], "close"],
    ]) {
      const seen = [];
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const outcome = await send(server, 3 * MiB, request);
        seen.push([outcome.status ?? outcome.error, outcome.connection]);
      }
      assert.deepEqual(seen, Array(ATTEMPTS).fill([status, connection]), `${label}: ${client}`);
    }
  }
  assert.deepEqual(requests, []);
});

test("a write pipelined behind the body of a refused media type or method is refused unserved", { timeout: 30_000 }, async t => {
  let verified = 0;
  const { server, requests } = await fixture(t, { authToken: undefined,
    tokenVerifier: async value => { verified++; return value === token ? { token: value, clientId: "fixture", scopes: [] } : undefined; } });
  const pipelined = rawHead(server, { ...callHeaders, "content-length": Buffer.byteLength(write) }) + write;
  for (const [label, status, , request] of refusedEarly) {
    const head = rawHead(server, { ...headersOf(request), "content-length": MiB }, methodOf(request));
    const exchange = rawExchange(t, server, head + " ".repeat(MiB) + pipelined);
    await exchange.closed;
    assert.match(exchange.text(), new RegExp(`^HTTP/1\\.1 ${status} `), label);
    assert.equal(exchange.text().match(/HTTP\/1\.1 /g).length, 1, `${label}: ${exchange.text()}`);
  }
  // The open response keeps the connection claimed. A served request would have reached the verifier at once,
  // before the connection closed under it.
  assert.equal(verified, refusedEarly.length, "a pipelined request was served");
  assert.deepEqual(requests, []);
});

// The listener passes a request that declares too large a body to the handler with its headers and no body, to
// learn whether the caller is authenticated. Whatever the headers name, that consultation must do no work.
const declaredOver = [
  ["POST", {}],
  ...["tools/list", "resources/list", "resources/read", "resources/templates/list", "prompts/list", "prompts/get", "completion/complete",
    "subscriptions/listen", "server/discover", "initialize", "ping", "notifications/cancelled", "notifications/initialized",
  ].map(method => ["POST", { "mcp-method": method, "mcp-name": undefined }]),
  ["POST", { "mcp-protocol-version": "2025-06-18", "mcp-method": undefined, "mcp-name": undefined }],
  ["GET", {}], ["HEAD", {}], ["DELETE", {}], ["PUT", {}], ["PATCH", {}], ["OPTIONS", {}],
];

test("a request that declares a body over the limit does no work, whatever its method and MCP headers name", { timeout: 60_000 }, async t => {
  let verified = 0;
  const { server, requests } = await fixture(t, { maxRequestBodySize: 2048, responseMode: "auto", authToken: undefined,
    tokenVerifier: async value => { verified++; return value === token ? { token: value, clientId: "fixture", scopes: [] } : undefined; } });
  // The body is the complete valid write, so a listener that read and served it would reach the fixture upstream.
  const body = padded(4096).toString("latin1");
  const declared = async (method, headers) => {
    const exchange = rawExchange(t, server, rawHead(server, { ...callHeaders, ...headers, "content-length": 4096 }, method) + body);
    await exchange.closed;
    return exchange.text();
  };
  for (const [method, headers] of declaredOver) {
    const label = `${method} ${JSON.stringify(headers)}`;
    const text = await declared(method, headers);
    assert.match(text, /^HTTP\/1\.1 413 /, label);
    assert.match(text, /\r\nconnection: close\r\n/i, label);
    assert.equal(text.match(/HTTP\/1\.1 /g).length, 1, label);
    assert.ok(method === "HEAD" || text.endsWith(refusal), label);
  }
  assert.equal(verified, declaredOver.length, "the verifier is asked once for each request");
  assert.deepEqual(requests, []);

  // Shutdown waits for every exchange the listener still holds, up to its grace period. None is left.
  const started = performance.now();
  await server.close();
  assert.ok(performance.now() - started < 1000, "the listener still held an exchange at shutdown");
});

test("the handler answers a declared over-limit request itself and leaves its body unread", async t => {
  const { requests, upstreamUrl } = await fixture(t);
  const handler = createPlakyHttpHandler({ apiKey, authToken: token, mode: "all", scopes: ["read", "write"], serverURL: upstreamUrl, maxRequestBodySize: 2048 });
  t.after(handler.close);
  for (const [method, headers] of declaredOver) {
    const init = { method, headers: { ...headersOf({ headers }), host: "127.0.0.1", "content-length": "4096" } };
    // Headers and no body is what the listener passes. The second request carries the complete valid write.
    const shapes = [new Request("http://127.0.0.1/mcp", init)];
    if (method !== "GET" && method !== "HEAD") shapes.push(new Request("http://127.0.0.1/mcp", { ...init, body: write }));
    for (const request of shapes) {
      const response = await handler.fetch(request);
      // The MCP library would answer its own 413 as a JSON-RPC error. This is the answer given before it is called.
      assert.deepEqual([response.status, await response.text(), request.bodyUsed], [413, refusal, false], `${method} ${JSON.stringify(headers)}`);
    }
  }
  assert.deepEqual(requests, []);
});

test("the MCP client reports the 413 for an 8 MiB tool call instead of a failed fetch", { timeout: 60_000 }, async t => {
  const { server, requests } = await fixture(t, { responseMode: "auto" });
  const client = new Client({ name: "body-limit", version: "1" }, { versionNegotiation: { mode: { pin: revision } } });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: { authorization: "Bearer " + token } },
  }));
  const seen = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    const error = await client.callTool({ name: "plaky_create_item",
      arguments: { spaceId: 1, boardId: 2, body: { title: "x".repeat(8 * MiB) } } }).then(() => undefined, caught => caught);
    seen.push(/413|Payload too large/.test(String(error?.message)) ? 413 : String(error?.cause?.code ?? error?.message ?? "resolved"));
  }
  assert.deepEqual(seen, Array(6).fill(413));
  assert.deepEqual(requests, []);
});

test("a body far beyond the discard bound is answered and is not read to its end", { timeout: 120_000 }, async t => {
  const { server, requests } = await fixture(t);
  const size = 1024 * MiB;
  // What a sender counts as written beyond the bound sits unread in the socket buffers between the two ends.
  const ceiling = MCP_HTTP_REFUSED_BODY_DISCARD_BYTES + 32 * MiB;
  for (const [label, status, ending, framing, opening] of [
    ["declared length", 413, refusal, { "content-length": size }, ""],
    ["chunked", 413, refusal, { "transfer-encoding": "chunked" }, `${size.toString(16)}\r\n`],
    // No declared length bounds a chunked body that is refused for another reason, so the discard bound does.
    ["chunked text/plain", 415, mediaType, { "content-type": "text/plain", "transfer-encoding": "chunked" }, `${size.toString(16)}\r\n`],
  ]) {
    const { text, written } = await uploadUntilClosed(t, server, rawHead(server, { ...callHeaders, ...framing }) + opening);
    assert.match(text, new RegExp(`^HTTP/1\\.1 ${status} `), label);
    assert.equal(text.match(/HTTP\/1\.1 /g).length, 1, label);
    assert.ok(text.endsWith(ending), label);
    assert.ok(written > MCP_HTTP_REFUSED_BODY_DISCARD_BYTES, `${label}: the listener closed after ${written} bytes`);
    assert.ok(written < ceiling, `${label}: the listener was sent ${written} bytes`);
  }
  // Real clients stop on their own. node:http ends its upload when the response ends, and fetch settles on the
  // response while its upload is cut off behind it.
  for (const framing of ["declared", "chunked"]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const outcome = await nodeHttp(server, size, framing);
      assert.deepEqual([outcome.status ?? outcome.error, outcome.text], [413, refusal], `node:http, ${framing}`);
      assert.ok(outcome.sent < ceiling, `node:http, ${framing}: the client sent ${outcome.sent} bytes`);
    }
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    let produced = 0;
    const block = Buffer.alloc(64 * 1024, 0x20);
    const body = new ReadableStream({
      pull(controller) {
        produced += block.length;
        if (produced > size) controller.close();
        else controller.enqueue(block);
      },
    });
    const response = await fetch(server.url, { method: "POST", headers: callHeaders, body, duplex: "half" });
    assert.deepEqual([response.status, await response.text()], [413, refusal], "fetch, chunked");
    // Node 22 and 24 stop pulling the body without cancelling it, so wait until nothing more is produced.
    for (let before = -1; before !== produced;) {
      before = produced;
      await delay(100);
    }
    assert.ok(produced < ceiling, `fetch: the client produced ${produced} bytes`);
  }
  assert.deepEqual(requests, []);
});

test("malformed framing during the discard closes the connection without a second response", { timeout: 30_000 }, async t => {
  const { server, requests } = await fixture(t, { maxRequestBodySize: 2048 });
  const exchange = rawExchange(t, server, rawHead(server, { ...callHeaders, "transfer-encoding": "chunked" })
    + `${(4096).toString(16)}\r\n${"x".repeat(4096)}\r\n`);
  await exchange.answered;
  exchange.socket.write("not-a-chunk-size\r\n");
  await exchange.closed;
  assert.match(exchange.text(), /^HTTP\/1\.1 413 /);
  assert.equal(exchange.text().match(/HTTP\/1\.1 /g).length, 1, exchange.text());
  assert.ok(exchange.text().endsWith(refusal));
  assert.deepEqual(requests, []);
});
