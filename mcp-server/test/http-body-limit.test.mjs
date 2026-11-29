// A request body over the limit is answered 413, and a caller that is still uploading must be able to read that
// answer. Closing the socket under an upload resets the connection, and the reset can overtake the response.
// Every exchange here uses a real client over a real loopback socket, and the Plaky upstream is a local fixture.
import assert from "node:assert/strict";
import { createServer, request as nodeRequest } from "node:http";
import { connect as openSocket } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { startPlakyHttpServer, DEFAULT_MCP_HTTP_MAX_BODY_BYTES } from "../esm/server/index.js";
import { MCP_HTTP_REFUSED_BODY_DISCARD_BYTES, MCP_HTTP_REFUSED_BODY_DISCARD_MS } from "../esm/server/http.js";

const apiKey = "body-limit-plaky-fixture-key";
const token = "body-limit-bearer-fixture-value";
const revision = "2026-07-28";
const MiB = 1024 * 1024;
// The reported race lost five answers in six. Twelve attempts per client and body shape would pass by chance
// about once in two billion runs at that rate.
const ATTEMPTS = 12;
const refusal = '{"error":"Payload too large"}';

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
  return { server, requests };
}

// Each client reports what a caller would see: the status and body, or the transport error code.
const failure = error => ({ error: error.cause?.code ?? error.code ?? error.message });

async function fetchDeclared(server, size) {
  try {
    const response = await fetch(server.url, { method: "POST", headers: callHeaders, body: padded(size) });
    return { status: response.status, connection: response.headers.get("connection"), text: await response.text() };
  } catch (error) {
    return failure(error);
  }
}

async function fetchChunked(server, size) {
  const head = Buffer.from(write);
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
    const response = await fetch(server.url, { method: "POST", headers: callHeaders, body, duplex: "half" });
    return { status: response.status, connection: response.headers.get("connection"), text: await response.text() };
  } catch (error) {
    return failure(error);
  }
}

// node:http with backpressure. `sent` counts the bytes the client handed to its socket before the exchange ended.
function nodeHttp(server, size, framing) {
  return new Promise(resolve => {
    const head = Buffer.from(write);
    const block = Buffer.alloc(64 * 1024, 0x20);
    let sent = 0;
    let answer;
    const req = nodeRequest(server.url, { method: "POST", agent: false, headers: {
      ...callHeaders, ...(framing === "declared" ? { "content-length": size } : { "transfer-encoding": "chunked" }),
    } }, res => {
      const parts = [];
      res.on("data", part => parts.push(part));
      res.on("end", () => { answer = { status: res.statusCode, connection: res.headers.connection, text: Buffer.concat(parts).toString() }; });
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
  "node:http, declared length": (server, size) => nodeHttp(server, size, "declared"),
  "node:http, chunked": (server, size) => nodeHttp(server, size, "chunked"),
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

function rawHead(server, headers) {
  const all = { host: `127.0.0.1:${server.port}`, ...headers };
  const lines = Object.entries(all).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}\r\n`);
  return `POST ${server.path} HTTP/1.1\r\n${lines.join("")}\r\n`;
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
  for (const framing of [{ "content-length": 4096 }, { "transfer-encoding": "chunked" }]) {
    const label = Object.keys(framing)[0];
    // The declared body never arrives in full, and the chunked body is cut off after it passed the limit.
    const sent = framing["content-length"] ? "x".repeat(100) : `${(4096).toString(16)}\r\n${"x".repeat(4096)}\r\n`;
    const exchange = rawExchange(t, server, rawHead(server, { ...callHeaders, ...framing }) + sent);
    await exchange.answered;
    assert.match(exchange.text(), /^HTTP\/1\.1 413 /, label);
    assert.match(exchange.text(), /\r\nconnection: close\r\n/i, label);
    assert.ok(exchange.text().endsWith(refusal), label);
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

test("an unauthenticated over-limit request is refused without the listener waiting for its body", { timeout: 30_000 }, async t => {
  let verified = 0;
  const { server, requests } = await fixture(t, { maxRequestBodySize: 2048, authToken: undefined,
    tokenVerifier: async value => { verified++; return value === token ? { token: value, clientId: "fixture", scopes: [] } : undefined; } });
  // With the timer mocked, a discard would hold the connection open until the test advanced the clock.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [label, headers, status] of [
    ["no bearer, declared over the limit", { ...callHeaders, authorization: undefined, "content-length": 4096 }, 413],
    ["wrong bearer, declared over the limit", { ...callHeaders, authorization: "Bearer " + token + "x", "content-length": 4096 }, 413],
    ["foreign Host, declared over the limit", { ...callHeaders, host: "plaky.example", "content-length": 4096 }, 413],
    ["foreign Origin, declared over the limit", { ...callHeaders, origin: "https://plaky.example", "content-length": 4096 }, 413],
    ["no bearer, chunked", { ...callHeaders, authorization: undefined, "transfer-encoding": "chunked" }, 401],
    ["other route, declared over the limit", { ...callHeaders, "content-length": 4096 }, 404],
  ]) {
    const head = status === 404 ? rawHead(server, headers).replace(server.path, "/other") : rawHead(server, headers);
    // One hundred bytes of a body that never completes, as a declared prefix or as an open chunk.
    const exchange = rawExchange(t, server, head + (headers["transfer-encoding"] ? "1000\r\n" : "") + "x".repeat(100));
    await exchange.closed;
    assert.match(exchange.text(), new RegExp(`^HTTP/1\\.1 ${status} `), label);
  }
  assert.equal(verified, 1, "only the well-formed wrong bearer reaches the verifier");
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

test("a body far beyond the discard bound is answered 413 and is not read to its end", { timeout: 120_000 }, async t => {
  const { server, requests } = await fixture(t);
  const size = 1024 * MiB;
  // What a sender counts as written beyond the bound sits unread in the socket buffers between the two ends.
  const ceiling = MCP_HTTP_REFUSED_BODY_DISCARD_BYTES + 32 * MiB;
  for (const [label, framing, opening] of [
    ["declared length", { "content-length": size }, ""],
    ["chunked", { "transfer-encoding": "chunked" }, `${size.toString(16)}\r\n`],
  ]) {
    const { text, written } = await uploadUntilClosed(t, server, rawHead(server, { ...callHeaders, ...framing }) + opening);
    assert.match(text, /^HTTP\/1\.1 413 /, label);
    assert.equal(text.match(/HTTP\/1\.1 /g).length, 1, label);
    assert.ok(text.endsWith(refusal), label);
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
