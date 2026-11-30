// A programmatic tokenVerifier that never settles. The listener cannot answer for it, so what matters is that
// nothing is read, dispatched or kept once the caller has gone. Loopback sockets and a local upstream fixture only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { connect as openSocket } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createPlakyHttpHandler, startPlakyHttpServer } from "../esm/server/index.js";

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc");

const apiKey = "token-verifier-plaky-fixture-key";
const token = "token-verifier-bearer-fixture-value";
const write = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
  name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} },
  _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "token-verifier", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  },
} });
const headers = {
  authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
  "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "plaky_create_item",
};

async function upstreamFixture(t) {
  const requests = [];
  const upstream = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    req.resume().on("end", () => res.writeHead(201, { "content-type": "application/json" }).end('{"id":7}'));
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  return { requests, options: { apiKey, mode: "all", scopes: ["read", "write"], serverURL: `http://127.0.0.1:${upstream.address().port}` } };
}

test("a caller that leaves while the token verifier is still pending is not held by the listener", { timeout: 30_000 }, async t => {
  const { requests, options } = await upstreamFixture(t);
  // The verifier keeps nothing: neither its request nor the promise it returns is referenced from here.
  let calls = 0;
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0, maxRequestBodySize: 2048,
    tokenVerifier: () => { calls++; return new Promise(() => undefined); } });
  t.after(server.close);
  const head = length => "POST " + server.path + " HTTP/1.1\r\n" + Object.entries({ host: `127.0.0.1:${server.port}`, ...headers, "content-length": length })
    .map(([key, value]) => `${key}: ${value}\r\n`).join("") + "\r\n";
  const sockets = [];
  let received = "";
  for (const text of [
    // A declared body over the limit, an unfinished body within it, and a complete valid write.
    head(4096) + write,
    head(1024) + write.slice(0, 100),
    head(Buffer.byteLength(write)) + write,
  ]) {
    const socket = openSocket(server.port, "127.0.0.1");
    t.after(() => socket.destroy());
    socket.on("error", () => undefined);
    socket.on("data", part => { received += part; });
    socket.on("connect", () => socket.write(text));
    sockets.push(socket);
  }
  while (calls < sockets.length) await delay(10);
  // A pending promise that nothing references does not keep its request alive. The runtime follows the
  // connection's abort signal through a weak reference to the request, so collect garbage before the callers leave.
  for (let round = 0; round < 5; round++) {
    collectGarbage();
    await delay(30);
  }
  // No answer is possible before the verifier settles: nothing is written and no connection is closed.
  assert.equal(received, "");
  assert.deepEqual(sockets.map(socket => socket.closed), [false, false, false]);

  const closed = sockets.map(socket => new Promise(resolve => socket.once("close", resolve)));
  for (const socket of sockets) socket.destroy();
  await Promise.all(closed);
  await delay(200);
  // Shutdown waits for every exchange the listener still holds, up to its ten-second grace period.
  const started = performance.now();
  await server.close();
  assert.ok(performance.now() - started < 1000, `shutdown waited ${Math.round(performance.now() - started)} ms for callers that had gone`);
  assert.deepEqual(requests, []);
});

test("the handler stops waiting for the token verifier when its request is aborted", { timeout: 30_000 }, async t => {
  const { requests, options } = await upstreamFixture(t);
  let calls = 0;
  const handler = createPlakyHttpHandler({ ...options, tokenVerifier: () => { calls++; return new Promise(() => undefined); } });
  t.after(handler.close);
  const request = signal => new Request("http://127.0.0.1/mcp", { method: "POST", body: write, signal, headers: { ...headers, host: "127.0.0.1" } });
  const controller = new AbortController();
  const answer = handler.fetch(request(controller.signal));
  assert.equal(await Promise.race([answer, delay(100, "pending")]), "pending");
  controller.abort();
  const settled = await Promise.race([answer, delay(1000, "pending")]);
  assert.notEqual(settled, "pending", "the handler still waits for the verifier of an aborted request");
  assert.equal(settled.status, 401);
  // A request that is already aborted is refused without asking the verifier.
  assert.equal((await handler.fetch(request(AbortSignal.abort()))).status, 401);
  assert.equal(calls, 1);

  // An abort after the verifier has answered changes nothing: the request was admitted and refused for its media type.
  const accepting = createPlakyHttpHandler({ ...options, tokenVerifier: async value => ({ token: value, clientId: "fixture", scopes: [] }) });
  t.after(accepting.close);
  const later = new AbortController();
  const refused = await accepting.fetch(new Request("http://127.0.0.1/mcp", { method: "POST", body: write, signal: later.signal,
    headers: { ...headers, host: "127.0.0.1", "content-type": "text/plain" } }));
  assert.equal(refused.status, 415);
  later.abort();
  await delay(10);
  assert.deepEqual(requests, []);
});

// An embedding server may abort the request's signal when the connection closes, after the answer. A rejection
// that nothing awaits ends a Node.js process, so this runs in a child process with the default behaviour.
test("a verifier that throws, rejects or answers leaves nothing behind for a later abort to reject", { timeout: 30_000 }, async () => {
  const module = new URL("../esm/server/index.js", import.meta.url).href;
  const verifiers = {
    throws: '() => { throw new Error("refused"); }',
    rejects: 'async () => { throw new Error("refused"); }',
    refuses: "() => undefined",
    "rejects after the abort": '() => new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 30))',
    "aborts, then rejects": '() => { controller.abort(); return Promise.reject(new Error("refused")); }',
    "aborts, then never settles": "() => { controller.abort(); return new Promise(() => undefined); }",
    "aborts, then throws": '() => { controller.abort(); throw new Error("refused"); }',
  };
  for (const [name, verifier] of Object.entries(verifiers)) {
    const program = `import { createPlakyHttpHandler } from ${JSON.stringify(module)};
      const controller = new AbortController(); const listeners = new Set();
      const handler = createPlakyHttpHandler({ apiKey: "token-verifier-plaky-fixture-key", mode: "all", scopes: ["read"],
        serverURL: "https://plaky.test", tokenVerifier: ${verifier} });
      const request = new Request("http://localhost/mcp", { method: "POST", body: "{}", signal: controller.signal, headers: {
        host: "localhost", authorization: "Bearer ${token}", "content-type": "application/json" } });
      const add = request.signal.addEventListener, remove = request.signal.removeEventListener;
      request.signal.addEventListener = function (...args) { listeners.add(args[1]); return add.apply(this, args); };
      request.signal.removeEventListener = function (...args) { listeners.delete(args[1]); return remove.apply(this, args); };
      const answer = handler.fetch(request);
      if (${JSON.stringify(name)} === "rejects after the abort") controller.abort();
      const { status } = await answer;
      controller.abort();
      await new Promise(resolve => setTimeout(resolve, 80));
      await handler.close();
      process.stdout.write(JSON.stringify({ status, listeners: listeners.size }));`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { timeout: 10_000 });
    assert.deepEqual(JSON.parse(stdout), { status: 401, listeners: 0 }, name);
  }
});
