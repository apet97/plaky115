// How a connection closes whose caller is still sending behind the response it is owed.
// The trace for the receipt itself is in formal-http.test.mjs.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";
import { MCP_HTTP_REFUSED_BODY_DISCARD_BYTES, MCP_HTTP_REFUSED_BODY_DISCARD_MS, startPlakyHttpServer } from "../esm/server/http.js";

const MiB = 1024 * 1024;
const token = "linger-http-bearer-fixture-value";
const revision = "2026-07-28";
const body = JSON.stringify({
  jsonrpc: "2.0", id: 1, method: "tools/call",
  params: {
    name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} },
    _meta: { "io.modelcontextprotocol/protocolVersion": revision, "io.modelcontextprotocol/clientInfo": { name: "linger", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} },
  },
});
const turns = async count => { for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve)); };

// An upstream that answers each write when told to, and a listener in front of it.
async function fixture(t, extra = {}) {
  const held = [];
  const upstream = createServer((req, res) => { req.resume().on("end", () => held.push(() => res.writeHead(201, { "content-type": "application/json" }).end('{"id":77}'))); });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const server = await startPlakyHttpServer({
    apiKey: "linger-http-plaky-fixture-key", authToken: token, mode: "all", scopes: ["read", "write"],
    serverURL: `http://127.0.0.1:${upstream.address().port}`, host: "127.0.0.1", port: 0, responseMode: "json", ...extra,
  });
  t.after(async () => { upstream.closeAllConnections(); upstream.close(); await server.close(); });
  const head = (length, bearer = token) => [
    `POST ${server.path} HTTP/1.1`, `host: 127.0.0.1:${server.port}`, `authorization: Bearer ${bearer}`, "content-type: application/json",
    "accept: application/json, text/event-stream", `mcp-protocol-version: ${revision}`, "mcp-method: tools/call", "mcp-name: plaky_create_item",
    `content-length: ${length}`, "", "",
  ].join("\r\n");
  return {
    server, head, call: head(body.length) + body,
    dispatched: async () => { while (held.length === 0) await turns(1); },
    answer: () => held.shift()(),
  };
}

// A client that keeps its own side open when the server ends the other, as a caller that is still sending does.
function client(t, server) {
  const socket = connect({ port: server.port, host: "127.0.0.1", allowHalfOpen: true });
  const state = { socket, text: "", ended: false, closed: false };
  socket.on("data", part => { state.text += part.toString("latin1"); });
  socket.on("end", () => { state.ended = true; });
  socket.on("error", () => undefined);
  socket.on("close", () => { state.closed = true; });
  t.after(() => socket.destroy());
  return state;
}

const until = async (predicate) => { while (!predicate()) await turns(1); };
const behind = {
  "a pipelined request": head => head(8 * MiB),
  "bytes that are not a request": () => "NOT HTTP\r\n\r\n",
};

for (const [label, rest] of Object.entries(behind)) {
  test(`a connection with ${label} behind its response ends after the time bound`, { timeout: 30_000 }, async t => {
    const { server, head, call, dispatched, answer } = await fixture(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const caller = client(t, server);
    caller.socket.write(call);
    await dispatched();
    caller.socket.write(rest(head));
    await turns(20);
    answer();
    await until(() => caller.ended);
    assert.match(caller.text, /"completed"/);
    await turns(20);
    assert.equal(caller.closed, false);
    t.mock.timers.tick(MCP_HTTP_REFUSED_BODY_DISCARD_MS - 1);
    await turns(20);
    caller.socket.write("x");
    await turns(50);
    assert.equal(caller.closed, false, "the listener closed before the time bound");
    t.mock.timers.tick(1);
    await turns(20);
    while (!caller.closed) { caller.socket.write("x"); await turns(5); }
  });

  test(`a connection with ${label} behind its response ends after the byte bound`, { timeout: 60_000 }, async t => {
    const { server, head, call, dispatched, answer } = await fixture(t);
    const caller = client(t, server);
    caller.socket.write(call);
    await dispatched();
    caller.socket.write(rest(head));
    await turns(20);
    answer();
    await until(() => caller.ended);
    const before = caller.socket.bytesWritten;
    const block = Buffer.alloc(MiB, "x");
    while (!caller.closed) {
      if (!caller.socket.write(block)) await new Promise(resolve => { caller.socket.once("drain", resolve); caller.socket.once("close", resolve); });
    }
    const sent = caller.socket.bytesWritten - before;
    assert.ok(sent > MCP_HTTP_REFUSED_BODY_DISCARD_BYTES, `the listener closed after ${sent} bytes`);
    assert.ok(sent < MCP_HTTP_REFUSED_BODY_DISCARD_BYTES + 32 * MiB, `the listener was sent ${sent} bytes`);
  });

  test(`a caller that closes behind ${label} ends the wait, and shutdown waits for one that does not`, { timeout: 30_000 }, async t => {
    const { server, head, call, dispatched, answer } = await fixture(t);
    const [leaving, staying] = [client(t, server), client(t, server)];
    for (const caller of [leaving, staying]) {
      caller.socket.write(call);
      await dispatched();
      caller.socket.write(rest(head));
      await turns(20);
      answer();
      await until(() => caller.ended);
    }
    leaving.socket.end();
    await until(() => leaving.closed);
    // Node counts a connection whose last response has ended as idle, and closes it when the shutdown begins.
    if (label !== "a pipelined request") return staying.socket.destroy();
    let stopped = false;
    const stopping = server.close().then(() => { stopped = true; });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(stopped, false);
    staying.socket.end();
    await stopping;
  });

  test(`a connection whose last request was not admitted closes at once behind ${label}, whatever it carried before`, { timeout: 30_000 }, async t => {
    const verdict = Promise.withResolvers();
    let asked = 0;
    const admit = { token: "t", clientId: "c", scopes: ["read", "write"], expiresAt: Math.floor(Date.now() / 1000) + 600 };
    const { server, head, call, dispatched, answer } = await fixture(t, {
      authToken: undefined, tokenVerifier: () => { asked++; return asked === 1 ? Promise.resolve(admit) : verdict.promise; },
    });
    const caller = client(t, server);
    caller.socket.write(call);
    await dispatched();
    answer();
    await until(() => /"completed"/.test(caller.text));
    caller.socket.write(call);
    await until(() => asked === 2);
    caller.socket.write(rest(head));
    await turns(20);
    verdict.resolve(undefined);
    await until(() => caller.ended || caller.closed);
    const block = Buffer.alloc(MiB, "x");
    let sent = 0;
    for (; sent < 32 && !caller.closed; sent++) {
      if (!caller.socket.write(block)) await new Promise(resolve => { caller.socket.once("drain", resolve); caller.socket.once("close", resolve); });
    }
    assert.ok(caller.closed && sent < 32, `the listener was sent ${sent} MiB`);
  });
}
