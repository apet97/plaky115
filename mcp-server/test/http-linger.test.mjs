// How a connection closes whose caller is still sending behind the response it is owed.
// The trace for the receipt itself is in formal-http.test.mjs.
import assert from "node:assert/strict";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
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
// A loop with a deadline of its own: one that never ends would outlive the time limit of its test.
const until = async (predicate, step = () => turns(1)) => {
  for (const started = performance.now(); !predicate(); await step()) {
    if (performance.now() - started > 20_000) throw new Error(`still waiting for ${predicate}`);
  }
};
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
    dispatched: () => until(() => held.length > 0),
    answer: () => held.shift()(),
    unanswered: () => held.length,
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

const block = Buffer.alloc(MiB, "x");
// Resolves when the socket takes more, or will not.
const push = socket => new Promise(resolve => {
  if (socket.write(block) || socket.destroyed) return setImmediate(resolve);
  const done = () => { socket.off("drain", done).off("close", done); resolve(); };
  socket.on("drain", done).on("close", done);
});
const timers = () => process.getActiveResourcesInfo().filter(kind => kind === "Timeout").length;
// Takes the timers of the discard bounds and no other: fetch has timers of its own, which must not be held.
function boundTimers(t) {
  const set = globalThis.setTimeout;
  const held = [];
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...rest) => {
    if (!/\bboundedDiscard\b/.test(new Error().stack)) return set(callback, delay, ...rest);
    const timer = set(() => undefined, 2 ** 30);
    timer.unref();
    held.push({ delay, expire: () => { if (!timer._destroyed) callback(); } });
    return timer;
  });
  return held;
}
// The listener's side of each connection that is accepted from now on.
function accepted(t) {
  const sockets = [];
  const note = ({ socket }) => sockets.push(socket);
  subscribe("net.server.socket", note);
  t.after(() => unsubscribe("net.server.socket", note));
  return sockets;
}

const behind = {
  "a pipelined request": head => head(8 * MiB),
  "bytes that are not a request": () => "NOT HTTP\r\n\r\n",
};

for (const [label, rest] of Object.entries(behind)) {
  test(`a connection with ${label} behind its response ends after the time bound`, { timeout: 30_000 }, async t => {
    const { server, head, call, dispatched, answer } = await fixture(t);
    const bounds = boundTimers(t);
    const caller = client(t, server);
    caller.socket.write(call);
    await dispatched();
    caller.socket.write(rest(head));
    await turns(20);
    answer();
    await until(() => caller.ended);
    assert.match(caller.text, /"completed"/);
    caller.socket.write("x");
    await turns(50);
    assert.equal(caller.closed, false, "the listener closed before the time bound");
    assert.deepEqual(bounds.map(({ delay }) => delay), [MCP_HTTP_REFUSED_BODY_DISCARD_MS]);
    bounds[0].expire();
    await turns(20);
    await until(() => caller.closed, () => { caller.socket.write("x"); return turns(5); });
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
    await until(() => caller.closed, () => push(caller.socket));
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
    const waiting = timers();
    leaving.socket.end();
    await until(() => leaving.closed);
    await until(() => timers() === waiting - 1);
    // Node counts a connection behind whose response nothing was refused as idle, and closes it when a shutdown begins.
    if (label !== "a pipelined request") return staying.socket.destroy();
    let stopped = false;
    const stopping = server.close().then(() => { stopped = true; });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(stopped, false);
    const ended = performance.now();
    staying.socket.end();
    await stopping;
    assert.ok(performance.now() - ended < 5_000, "the shutdown waited on for a caller that had closed");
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
    let sent = 0;
    for (; sent < 32 && !caller.closed; sent++) await push(caller.socket);
    assert.ok(caller.closed && sent < 32, `the listener was sent ${sent} MiB`);
  });
}

for (const [label, rest] of Object.entries(behind)) {
  test(`a shutdown that begins while a write is in flight waits for a caller whose connection ends behind ${label}`, { timeout: 30_000 }, async t => {
    const { server, head, call, dispatched, answer } = await fixture(t);
    const caller = client(t, server);
    caller.socket.pause().write(call);
    await dispatched();
    caller.socket.write(rest(head));
    await push(caller.socket);
    const stopping = server.close();
    await turns(50);
    answer();
    await new Promise(resolve => setTimeout(resolve, 200));
    for (let sent = 0; sent < 6; sent++) await push(caller.socket);
    caller.socket.resume();
    await until(() => caller.ended || caller.closed);
    assert.match(caller.text, /"completed"/);
    caller.socket.end();
    await stopping;
  });
}

// What is answered before it is admitted holds no connection open, whatever the connection carried before.
for (const [label, make] of Object.entries({
  "an expectation": head => head(64 * MiB).replace("\r\n\r\n", "\r\nexpect: something\r\n\r\n"),
  "a wrong bearer": head => head(64 * MiB, `${token}x`),
  "an unknown path": head => head(64 * MiB).replace(" /mcp ", " /no "),
  "a GET with a body": head => head(9).replace("POST", "GET"),
  "a TRACE": head => head(64 * MiB).replace("POST", "TRACE"),
  "a body over the limit from a foreign host": head => head(64 * MiB).replace(/host: [^\r]+/, "host: example.test"),
})) {
  test(`a connection closes at once behind ${label} that follows a write`, { timeout: 30_000 }, async t => {
    const { server, head, call, dispatched, answer, unanswered } = await fixture(t);
    const sockets = accepted(t);
    const caller = client(t, server);
    caller.socket.write(call);
    await dispatched();
    answer();
    await until(() => /"completed"/.test(caller.text));
    caller.socket.write(make(head));
    await until(() => caller.text.match(/HTTP\/1\.1 /g).length === 2);
    await until(() => sockets[0].destroyed, () => new Promise(resolve => setTimeout(resolve, 5)));
    assert.match(caller.text.slice(caller.text.lastIndexOf("HTTP/1.1")), /^HTTP\/1\.1 4/);
    assert.equal(unanswered(), 0);
  });
}

// Nothing behind the end of a connection is parsed. A CONNECT that is parsed destroys the socket with the receipt.
for (const [label, rest] of Object.entries({ "a CONNECT": () => "CONNECT x:1 HTTP/1.1\r\nhost: x\r\n\r\n", "a whole write": (_head, call) => call, ...behind })) {
  test(`${label} that arrives after the listener ended an idle connection changes nothing`, { timeout: 30_000 }, async t => {
    const { server, head, call, dispatched, answer, unanswered } = await fixture(t);
    const sockets = accepted(t);
    const caller = client(t, server);
    caller.socket.write(call);
    await dispatched();
    answer();
    await until(() => /"completed"/.test(caller.text));
    // What the idle timer of node:http does.
    sockets[0].emit("timeout");
    await until(() => caller.ended);
    const { bytesRead } = sockets[0];
    const late = rest(head, call);
    caller.socket.write(late);
    await until(() => sockets[0].bytesRead >= bytesRead + late.length);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(sockets[0].destroyed, false);
    assert.equal(unanswered(), 0);
    assert.equal(caller.text.match(/HTTP\/1\.1 /g).length, 1);
  });
}

test("a request that ran out of time behind a call in flight gets no answer when it is completed later", { timeout: 30_000 }, async t => {
  const { server, call, dispatched, answer, unanswered } = await fixture(t);
  const sockets = accepted(t);
  const caller = client(t, server);
  caller.socket.write(call);
  await dispatched();
  caller.socket.write(call.slice(0, 20));
  await until(() => sockets[0].bytesRead === call.length + 20);
  await turns(5);
  // What node:http does when the headers are late.
  sockets[0].server.emit("clientError", Object.assign(new Error("late"), { code: "ERR_HTTP_REQUEST_TIMEOUT" }), sockets[0]);
  caller.socket.write(call.slice(20));
  await until(() => sockets[0].bytesRead === 2 * call.length);
  await turns(50);
  answer();
  await until(() => caller.ended);
  assert.match(caller.text, /"completed"/);
  assert.equal(caller.text.match(/HTTP\/1\.1 /g).length, 1);
  assert.equal(unanswered(), 0);
});

test("the body of a refused request and what follows it share the byte bound", { timeout: 60_000 }, async t => {
  const { server, head } = await fixture(t);
  const caller = client(t, server);
  caller.socket.write(head(60 * MiB));
  let sent = 0;
  for (; sent < 60 && !caller.closed; sent++) await push(caller.socket);
  assert.equal(sent, 60);
  await until(() => caller.ended);
  assert.match(caller.text, /^HTTP\/1\.1 413 /);
  for (; sent < 120 && !caller.closed; sent++) await push(caller.socket);
  assert.ok(sent > MCP_HTTP_REFUSED_BODY_DISCARD_BYTES / MiB && sent < 100, `the listener was sent ${sent} MiB`);
});

test("the body of a refused request and what follows it share the time bound", { timeout: 30_000 }, async t => {
  const { server, head } = await fixture(t);
  const bounds = boundTimers(t);
  const now = performance.now.bind(performance);
  let ahead = 0;
  t.mock.method(performance, "now", () => now() + ahead);
  const caller = client(t, server);
  caller.socket.write(head(5 * MiB) + "x");
  await until(() => / 413 /.test(caller.text));
  assert.equal(bounds[0].delay, MCP_HTTP_REFUSED_BODY_DISCARD_MS);
  ahead = MCP_HTTP_REFUSED_BODY_DISCARD_MS - 5_000;
  caller.socket.write(Buffer.alloc(5 * MiB - 1, "x"));
  for (let count = 0; count < 20_000 && !caller.ended; count++) await turns(1);
  assert.equal(caller.ended, true);
  assert.equal(bounds.length, 2);
  assert.ok(bounds[1].delay > 0 && bounds[1].delay <= 5_000, `what followed the body was given ${bounds[1].delay} ms`);
  bounds[1].expire();
  for (let count = 0; count < 20_000 && !caller.closed; count++) { caller.socket.write("x"); await turns(1); }
  assert.equal(caller.closed, true);
});

// A timer that fires late leaves less than no time, which is no reason to warn.
test("a refused body that is cut at the time bound leaves no time for what follows it", { timeout: 30_000 }, async t => {
  const { server, head } = await fixture(t);
  const bounds = boundTimers(t);
  const now = performance.now.bind(performance);
  let ahead = 0;
  t.mock.method(performance, "now", () => now() + ahead);
  const caller = client(t, server);
  caller.socket.write(head(5 * MiB) + "x");
  await until(() => / 413 /.test(caller.text));
  ahead = MCP_HTTP_REFUSED_BODY_DISCARD_MS + 50;
  bounds[0].expire();
  for (let count = 0; count < 20_000 && bounds.length < 2; count++) await turns(1);
  assert.equal(bounds[1].delay, 0);
});

for (const [label, text] of Object.entries({
  "bytes that are no request": "NOT HTTP\r\n\r\n",
  "a malformed chunk": `POST /mcp HTTP/1.1\r\nhost: 127.0.0.1\r\ntransfer-encoding: chunked\r\n\r\nzz\r\n`,
  "an unknown path with an unfinished body": "POST /no HTTP/1.1\r\nhost: 127.0.0.1\r\ncontent-length: 9\r\n\r\nx",
})) {
  test(`a caller that was not admitted and stays silent behind ${label} is not held`, { timeout: 30_000 }, async t => {
    const { server } = await fixture(t);
    const sockets = accepted(t);
    const caller = client(t, server);
    caller.socket.write(text);
    await until(() => caller.ended);
    await until(() => sockets.length === 1 && sockets[0].destroyed);
    assert.match(caller.text, /^HTTP\/1\.1 40[04] /);
    assert.equal(caller.text.match(/HTTP\/1\.1 /g).length, 1);
  });

  test(`a caller that was not admitted is held no longer than the time bound when the end of this side does not leave behind ${label}`, { timeout: 30_000 }, async t => {
    const { server } = await fixture(t);
    const sockets = accepted(t);
    const caller = client(t, server);
    await until(() => sockets.length === 1);
    // The end of this side never leaves.
    sockets[0].end = () => sockets[0];
    const bounds = boundTimers(t);
    caller.socket.write(text);
    await until(() => bounds.length === 1);
    assert.equal(sockets[0].destroyed, false);
    assert.equal(bounds[0].delay, MCP_HTTP_REFUSED_BODY_DISCARD_MS);
    bounds[0].expire();
    assert.equal(sockets[0].destroyed, true);
  });
}

// What a caller can still send behind the response of a write that it has not read: a prefix and a unit that is
// repeated. The listener decides on the prefix and goes on receiving the unit.
const matrix = {
  "nothing": () => ["", ""],
  "nothing at first, then bytes that are no request": () => ["", "q"],
  "bytes that are no request": () => ["NOT HTTP\r\n\r\n", "x"],
  "line ends": () => ["\r\n", "\r\n"],
  "a request": head => [head({ "content-length": 16 * MiB }), " "],
  "a request with a malformed chunk": head => [head({ "transfer-encoding": "chunked" }) + "zz\r\n", "z"],
  "an oversized header": () => ["GET / HTTP/1.1\r\nhost: x\r\nx-a: ", "a"],
  "half a request line": () => ["POST /mc", "p"],
  "half the headers": head => [head({}).slice(0, -2) + "x-b: ", "b\r\nx-b: "],
  "a chunked body over the limit": head => [head({ "transfer-encoding": "chunked" }) + `${(8 * MiB).toString(16)}\r\n`, " "],
  "a method that is refused": head => [head({ "content-length": 4 * MiB }).replace(/^POST/, "PUT"), " "],
  "a wrong bearer": head => [head({ "content-length": 16 * MiB, authorization: `Bearer ${token}x` }), " "],
  "an unknown path": head => [head({ "content-length": 16 * MiB }).replace(" /mcp ", " /no "), " "],
  "an expectation": head => [head({ "content-length": 16 * MiB, expect: "something" }), " "],
  "a CONNECT": () => ["CONNECT x:1 HTTP/1.1\r\nhost: x\r\n\r\n", " "],
  "an upgrade": head => [head({ "content-length": 4 * MiB, connection: "upgrade", upgrade: "websocket" }), " "],
};
// The cells that may lose the receipt, each with its reason. Every other cell reads it.
const later = "a later request is served on its own, and one that is not admitted, or not yet, holds no connection open";
const leaves = "a CONNECT counts as a caller that has left";
const exceptions = new Map([
  ["a wrong bearer / after / keep-alive", later],
  ["an unknown path / after / keep-alive", later],
  ["an expectation / after / keep-alive", later],
  ["a request with a malformed chunk / after / keep-alive", later],
  ["a CONNECT / before / keep-alive", leaves],
  ["a CONNECT / after / keep-alive", leaves],
]);
// Node's own idle timer for a connection, which closes one this much later than `keepAliveTimeout` at the latest.
const longerThanIdle = 7_000;

test("a caller that still sends behind the response of a write reads it, but for the declared exceptions", { timeout: 180_000 }, async t => {
  const dispatched = new Map();
  const upstream = createServer((req, res) => {
    req.resume().on("end", () => {
      const id = /spaces\/(\d+)\//.exec(req.url)[1];
      dispatched.set(id, [...(dispatched.get(id) ?? []), () => res.writeHead(201, { "content-type": "application/json" }).end('{"id":77}')]);
    });
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const servers = {};
  for (const responseMode of ["json", "sse", "auto"]) {
    servers[responseMode] = await startPlakyHttpServer({ apiKey: "linger-http-plaky-fixture-key", authToken: token, mode: "all", scopes: ["read", "write"],
      serverURL: `http://127.0.0.1:${upstream.address().port}`, host: "127.0.0.1", port: 0, responseMode });
  }
  t.after(async () => { upstream.closeAllConnections(); upstream.close(); await Promise.all(Object.values(servers).map(server => server.close())); });
  const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  const run = async ({ kind, when, connection, responseMode, idle, id }) => {
    const server = servers[responseMode];
    const head = headers => [`POST ${server.path} HTTP/1.1`, ...Object.entries({ host: `127.0.0.1:${server.port}`, authorization: `Bearer ${token}`,
      "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": revision,
      "mcp-method": "tools/call", "mcp-name": "plaky_create_item", ...headers }).map(([name, value]) => `${name}: ${value}`), "", ""].join("\r\n");
    const [prefix, unit] = matrix[kind](head);
    const { socket, ...none } = client(t, server);
    void none;
    const parts = [];
    socket.pause().on("data", part => parts.push(part));
    const text = body.replace('"spaceId":1', `"spaceId":${id}`);
    const send = size => unit === "" || socket.destroyed || socket.write(unit.repeat(Math.ceil(size / unit.length))) ? pause(15)
      : Promise.race([pause(1_000), new Promise(resolve => socket.once("drain", resolve).once("close", resolve))]);
    socket.write(head({ ...(connection === "close" ? { connection } : {}), "content-length": text.length }) + text);
    await until(() => dispatched.has(String(id)), () => pause(5));
    if (when === "before" && prefix !== "") { socket.write(prefix); await pause(30); await send(MiB / 4); }
    dispatched.get(String(id))[0]();
    await pause(250);
    if (when === "after" && prefix !== "") { socket.write(prefix); await pause(30); }
    await send(MiB / 2);
    await pause(idle);
    for (let more = 0; more < 4; more++) await send(MiB / 16);
    socket.resume();
    await Promise.race([new Promise(resolve => socket.once("end", resolve).once("close", resolve)), pause(1_500)]);
    await pause(30);
    socket.destroy();
    return /"completed"/.test(Buffer.concat(parts).toString("latin1"));
  };
  const cells = [];
  for (const kind of Object.keys(matrix)) for (const when of ["before", "after"]) for (const connection of ["keep-alive", "close"]) {
    for (const responseMode of Object.keys(servers)) cells.push({ kind, when, connection, responseMode, idle: 0 });
    cells.push({ kind, when, connection, responseMode: "json", idle: longerThanIdle });
  }
  for (const [index, cell] of cells.entries()) cell.id = index + 1;
  const lost = [];
  const name = ({ kind, when, connection, responseMode, idle }) => `${kind} / ${when} / ${connection} / ${responseMode} / ${idle}`;
  // The cells that wait run side by side with the others, a few at a time.
  const queue = async some => { for (const cell of some) if (!await run(cell)) lost.push(cell); };
  const quick = cells.filter(cell => cell.idle === 0);
  const slow = cells.filter(cell => cell.idle !== 0);
  await Promise.all([
    ...Array.from({ length: 16 }, (_, lane) => queue(quick.filter((_cell, index) => index % 16 === lane))),
    ...Array.from({ length: 16 }, (_, lane) => queue(slow.filter((_cell, index) => index % 16 === lane))),
  ]);
  assert.deepEqual(lost.filter(({ kind, when, connection }) => !exceptions.has(`${kind} / ${when} / ${connection}`)).map(name), []);
  // Nothing behind a write was dispatched, and no write twice.
  assert.deepEqual(cells.map(({ id }) => dispatched.get(String(id))?.length), cells.map(() => 1));
  assert.equal(dispatched.size, cells.length);
});
