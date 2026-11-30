import assert from "node:assert/strict";
import { createServer, request as nodeRequest } from "node:http";
import { connect as openSocket } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import {
  createPlakyHttpHandler, startPlakyHttpServer, DEFAULT_MCP_HTTP_MAX_BODY_BYTES, MAX_MCP_HTTP_BODY_BYTES,
  MCP_HTTP_SHUTDOWN_GRACE_MS,
} from "../esm/server/index.js";

const apiKey = "http-plaky-fixture-credential";
const token = "separate-mcp-bearer-fixture-value";
const options = { apiKey, authToken: token, mode: "curated", scopes: ["read", "write"], serverURL: "https://plaky.test" };
const endpoint = "http://localhost/mcp";

function post(headers = {}, body = "{}", url = endpoint) {
  return new Request(url, { method: "POST", body, headers: {
    host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", ...headers,
  } });
}

function checkHeaders(response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
}

async function checkError(response, status) {
  assert.equal(response.status, status);
  checkHeaders(response);
  const text = await response.text();
  for (const secret of [apiKey, token, "signature=fixture"]) assert.ok(!text.includes(secret));
  return JSON.parse(text);
}

test("HTTP rejects unauthorized requests, wrong routes, hostnames and origins before verification", async t => {
  let calls = 0;
  const handler = createPlakyHttpHandler({ ...options, authToken: undefined,
    tokenVerifier: async () => { calls++; throw new Error(`${apiKey} ${token} https://example.test/?signature=fixture`); } });
  t.after(handler.close);
  for (const headers of [{}, { authorization: "Basic abc" }, { authorization: "Bearer  abc" },
    { authorization: "Bearer a b" }, { authorization: "Bearer abc,def" }]) {
    const response = await handler.fetch(post(headers));
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
    assert.deepEqual(await checkError(response, 401), { error: "Unauthorized" });
  }
  for (const url of [endpoint + "/", endpoint + "?x=1", "http://localhost/else"]) {
    assert.deepEqual(await checkError(await handler.fetch(post({}, "{}", url)), 404), { error: "Not found" });
  }
  for (const headers of [{ host: "bad.test" }, { host: "user@localhost" }, { origin: "https://bad.test" },
    { origin: "" }, { origin: "null" }, { origin: "http://localhost/other" }]) {
    await checkError(await handler.fetch(post({ authorization: "Bearer test", ...headers })), 403);
  }
  assert.equal(calls, 0);
  await checkError(await handler.fetch(post({ authorization: "Bearer test" })), 401);
  assert.equal(calls, 1);
});

test("HTTP accepts only the configured credential and exact configured browser origin", async t => {
  const handler = createPlakyHttpHandler({ ...options, allowedOrigins: ["https://browser.test:8443"], maxRequestBodySize: 64 });
  t.after(handler.close);
  await checkError(await handler.fetch(post({ authorization: "Bearer wrong" })), 401);
  const authorization = "bEaReR " + token;
  for (const origin of ["http://browser.test:8443", "https://browser.test"]) {
    await checkError(await handler.fetch(post({ origin, authorization })), 403);
  }
  const origin = "https://browser.test:8443";
  await checkError(await handler.fetch(post({ origin, authorization }, "x".repeat(65))), 413);
  await checkError(await handler.fetch(post({ authorization, "content-length": "65" })), 413);
  await handler.close();
  await checkError(await handler.fetch(post({ authorization })), 500);
});

test("HTTP verifier receives the bearer and request, and anonymous access requires explicit loopback configuration", async t => {
  const request = post({ authorization: "Bearer delegated" }, "invalid json");
  const verified = createPlakyHttpHandler({
    ...options, authToken: undefined,
    async tokenVerifier(value, received) {
      assert.equal(received, request);
      assert.equal(value, "delegated");
      return { token: value, clientId: "fixture", scopes: ["read"] };
    },
  });
  t.after(verified.close);
  assert.equal((await checkError(await verified.fetch(request), 400)).error.code, -32700);
  const anonymous = createPlakyHttpHandler({ ...options, authToken: undefined, allowUnauthenticatedLocalhost: true });
  t.after(anonymous.close);
  assert.equal((await checkError(await anonymous.fetch(post({}, "invalid json")), 400)).error.code, -32700);
  await checkError(await anonymous.fetch(post({ host: "other.test" })), 403);
});

test("modern-only HTTP rejects a 2025 initialize request", async t => {
  const handler = createPlakyHttpHandler(options);
  t.after(handler.close);
  const request = post({ authorization: "Bearer " + token }, JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "legacy", version: "1" } },
  }));
  const response = await handler.fetch(request);
  assert.ok(response.status >= 400 && response.status < 500);
  assert.ok((await checkError(response, response.status)).error);
});

test("handler and server reject insecure configuration before listening", async () => {
  for (const authToken of [undefined, "", "too short", apiKey, " leading-space-token", token + "\u007f"]) {
    assert.throws(() => createPlakyHttpHandler({ ...options, authToken }), /auth|token/i);
  }
  for (const path of ["mcp", "/a/../mcp", "/a\n", "//other", "/mcp?", "/mcp#f", "/x/%2e%2e/mcp"]) {
    assert.throws(() => createPlakyHttpHandler({ ...options, path }), /path/);
  }
  for (const limit of [0, -1, Infinity, 0.5, MAX_MCP_HTTP_BODY_BYTES + 1]) {
    assert.throws(() => createPlakyHttpHandler({ ...options, maxRequestBodySize: limit }), /limit/);
  }
  const anonymous = { ...options, authToken: undefined, allowUnauthenticatedLocalhost: true };
  assert.throws(() => createPlakyHttpHandler({ ...anonymous, allowedHostnames: ["remote.test"] }), /loopback/);
  await createPlakyHttpHandler(anonymous).close();
  for (const config of [
    { host: "0.0.0.0", allowedHostnames: ["remote.test"] },
    { host: "::", allowRemoteBind: true },
    { host: "192.0.2.15", allowRemoteBind: true, allowedHostnames: [] },
    { host: "0.0.0.0", allowRemoteBind: true, allowedHostnames: ["remote.test"], authToken: "a".repeat(31) },
    { ...anonymous, host: "0.0.0.0", allowRemoteBind: true, allowedHostnames: ["localhost"] },
  ]) await assert.rejects(startPlakyHttpServer({ ...options, ...config }), /remote/i);
});

async function exerciseClient(t, url, fetchMcp) {
  const responses = [];
  let disconnect;
  const client = new Client({ name: "http-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const skills = new SkillsClient(client);
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: "Bearer " + token } },
    fetch: async (input, init) => {
      const signal = disconnect ? AbortSignal.any([disconnect.signal, init?.signal].filter(Boolean)) : init?.signal;
      const response = await fetchMcp(input, { ...init, signal });
      checkHeaders(response);
      responses.push(response.headers.get("content-type"));
      return response;
    },
  }));
  assert.ok((await client.listTools()).tools.some(tool => tool.name === "plaky_plan_mutation"));
  const read = await client.callTool({ name: "plaky_search_docs", arguments: { query: "items", limit: 1 } });
  assert.equal(read.structuredContent.hits.length, 1);
  const resource = await client.readResource({ uri: "plaky://docs/index" });
  assert.ok(JSON.parse(resource.contents[0].text).length > 1);
  assert.equal(skills.supported, true);
  const { skills: catalog } = await skills.list();
  assert.equal(catalog.length, 2);
  for (const skill of catalog) {
    assert.deepEqual((await skills.get(skill.uri)).skill, skill);
    assert.equal((await skills.read(skill)).verified, true);
  }

  let writes = 0;
  const started = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(new URL(input).origin, options.serverURL);
    assert.equal(init.method, "POST");
    assert.equal(init.signal.aborted, false);
    writes++;
    if (disconnect) {
      started.resolve();
      await new Promise((_, reject) => init.signal.addEventListener("abort", () => {
        aborted.resolve();
        reject(init.signal.reason);
      }, { once: true }));
    }
    return Response.json({ id: "9007199254740993" });
  });
  const mutation = { workflowId: "comments.add", input: { spaceId: "1", boardId: "2", itemId: "3", text: "Fixture" } };
  const plan = await client.callTool({ name: "plaky_execute_mutation_workflow", arguments: mutation });
  assert.equal(plan.structuredContent.dryRun, true);
  assert.equal(writes, 0);
  const result = await client.callTool({ name: "plaky_execute_mutation_workflow",
    arguments: { ...mutation, input: plan.structuredContent.input, dryRun: false } });
  assert.notEqual(result.isError, true, result.content[0].text);
  const [receipt] = result.structuredContent.receipts;
  assert.equal(receipt.status, "completed");
  assert.equal(receipt.targetIds.commentId, "9007199254740993");
  assert.equal(writes, 1);
  assert.ok(responses.some(type => type?.startsWith("text/event-stream")));

  disconnect = new AbortController();
  const pending = client.callTool({ name: "plaky_execute_mutation_workflow",
    arguments: { ...mutation, input: plan.structuredContent.input, dryRun: false } }).catch(() => undefined);
  await started.promise;
  disconnect.abort();
  await aborted.promise;
  await client.close();
  await pending;
  assert.equal(writes, 2);
}

test("Web handler serves pinned MCP tools, receipts, docs and verified skills over SSE", { timeout: 5000 }, async t => {
  const handler = createPlakyHttpHandler({ ...options, responseMode: "sse" });
  t.after(handler.close);
  await exerciseClient(t, endpoint, (input, init) => {
    const request = new Request(input, init);
    request.headers.set("host", "localhost");
    return handler.fetch(request);
  });
});

test("loopback HTTP streams pinned MCP calls and rejects oversized declared and chunked requests", { timeout: 10000 }, async t => {
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0,
    path: "/rpc", responseMode: "sse", maxRequestBodySize: 4096 });
  t.after(server.close);
  assert.equal(server.url, `http://127.0.0.1:${server.port}/rpc`);
  for (const framing of [{ "content-length": "4097" }, { "transfer-encoding": "chunked" }]) {
    const response = await new Promise((resolve, reject) => {
      const req = nodeRequest(server.url, { method: "POST", headers: {
        ...framing, authorization: "Bearer " + token, "content-type": "application/json",
      } }, resolve);
      req.on("error", reject);
      req.setTimeout(3000, () => req.destroy(new Error("413 did not arrive during upload")));
      req.write("x".repeat(framing["content-length"] ? 1 : 4097));
    });
    assert.equal(response.statusCode, 413);
    checkHeaders({ headers: new Headers(response.headers) });
    response.resume();
  }
  await exerciseClient(t, server.url, fetch);
});

function rpc(method, params, extraHeaders = {}) {
  const name = params.name ?? params.uri;
  return {
    headers: {
      authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(name === undefined ? {} : { "mcp-name": name }), ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "http-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    } } }),
  };
}

const commentWrite = { name: "plaky_execute_mutation_workflow",
  arguments: { workflowId: "comments.add", input: { spaceId: "1", boardId: "2", itemId: "3", text: "Fixture" }, dryRun: false } };

function send(server, { method = "POST", headers = {}, chunks = [], end = true } = {}) {
  const exchange = Promise.withResolvers();
  const req = nodeRequest(server.url, { method, headers }, res => {
    const body = [];
    res.on("data", chunk => body.push(chunk));
    res.on("end", () => exchange.resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(body).toString() }));
    res.on("error", exchange.reject);
  });
  req.on("error", exchange.reject);
  for (const chunk of chunks) req.write(chunk);
  if (end) req.end();
  return { req, response: exchange.promise };
}

function mockUpstream(t, respond) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(new URL(input).origin, options.serverURL);
    calls.push(init);
    return respond(init);
  });
  return calls;
}

async function connect(t, url, fetchMcp) {
  const client = new Client({ name: "http-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: "Bearer " + token } }, fetch: fetchMcp,
  }));
  return client;
}

test("a verified token's scopes neither widen nor narrow the startup scope set", async t => {
  const calls = mockUpstream(t, () => Response.json({}));
  const deleteItem = { name: "plaky_delete_item", arguments: { spaceId: "1", boardId: "2", itemId: "3" } };
  for (const [startup, granted, mounted] of [
    [["read"], ["read", "write", "destructive"], false],
    [["read", "write", "destructive"], ["read"], true],
  ]) {
    const handler = createPlakyHttpHandler({ ...options, authToken: undefined, mode: "all", scopes: startup,
      tokenVerifier: async value => ({ token: value, clientId: "fixture", scopes: granted }) });
    t.after(handler.close);
    const client = await connect(t, endpoint, (input, init) => {
      const request = new Request(input, init);
      request.headers.set("host", "localhost");
      return handler.fetch(request);
    });
    const { tools } = await client.listTools();
    assert.equal(tools.some(tool => tool.name === deleteItem.name), mounted);
    assert.equal(tools.length, mounted ? 41 : 23);
    calls.length = 0;
    if (mounted) {
      assert.equal((await client.callTool(deleteItem)).structuredContent.receipts[0].status, "completed");
      assert.deepEqual(calls.map(init => init.method), ["DELETE"]);
    } else {
      await assert.rejects(client.callTool(deleteItem), /not found/i);
      assert.equal(calls.length, 0);
    }
  }
});

test("loopback HTTP delivers receipts for validation, transport and post-success failures", { timeout: 5000 }, async t => {
  const server = await startPlakyHttpServer({ ...options, mode: "all", host: "127.0.0.1", port: 0 });
  t.after(server.close);
  const client = await connect(t, server.url, fetch);
  let failure;
  const calls = mockUpstream(t, () => {
    if (failure === "transport") throw new TypeError("fetch failed");
    return Response.json({ id: "9007199254740993", title: "x".repeat(1048576) }, { status: 201 });
  });
  const expected = {
    validation: ["validation", "failed", false, false, 0],
    transport: ["connection", "ambiguous", true, true, 1],
    "post-success": ["usage", "completed", true, false, 1],
  };
  for (failure of Object.keys(expected)) {
    calls.length = 0;
    const result = await client.callTool({ name: "plaky_create_item",
      arguments: { spaceId: "1", boardId: "2", ...(failure === "validation" ? {} : { body: {} }) } });
    assert.equal(result.isError, true);
    const { error } = result.structuredContent;
    const [receipt] = error.receipts;
    assert.deepEqual([error.category, receipt.status, receipt.attempted, error.mayHaveCommitted, calls.length], expected[failure], failure);
    assert.equal(error.retryable, false);
    assert.equal(receipt.targetIds.itemId, failure === "post-success" ? "9007199254740993" : undefined);
    for (const secret of [apiKey, token]) assert.ok(!JSON.stringify(result).includes(secret));
  }
});

test("a body that overflows after a complete write message is rejected before dispatch", { timeout: 5000 }, async t => {
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0, maxRequestBodySize: 4096 });
  t.after(server.close);
  const calls = mockUpstream(t, () => Response.json({ id: "7" }));
  const { headers, body } = rpc("tools/call", commentWrite, { "transfer-encoding": "chunked" });
  assert.ok(body.length < 4096);
  const { req, response } = send(server, { headers, chunks: [body], end: false });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(calls.length, 0);
  req.end(" ".repeat(4096));
  assert.equal((await response).status, 413);
  assert.equal(calls.length, 0);

  const complete = await send(server, { headers: rpc("tools/call", commentWrite).headers, chunks: [body] }).response;
  assert.equal(complete.status, 200);
  assert.equal(JSON.parse(complete.text).result.structuredContent.receipts[0].status, "completed");
  assert.deepEqual(calls.map(init => init.method), ["POST"]);
});

test("the default HTTP body limit rejects a larger base64 upload before dispatch", async t => {
  const handler = createPlakyHttpHandler({ ...options, mode: "all" });
  t.after(handler.close);
  const calls = mockUpstream(t, () => Response.json({ id: "7" }));
  const { headers, body } = rpc("tools/call", { name: "plaky_upload_item_file", arguments: {
    spaceId: "1", boardId: "2", itemId: "3", fileName: "a.bin", fileBase64: "A".repeat(DEFAULT_MCP_HTTP_MAX_BODY_BYTES),
  } });
  await checkError(await handler.fetch(post(headers, body)), 413);
  assert.equal(calls.length, 0);
});

test("a JSON number that overflows to Infinity is refused unattempted, never planned or sent as null", async t => {
  const writes = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    if (init.method !== "GET") writes.push(`${init.method} ${new URL(input).pathname} ${init.body}`);
    return Response.json({ id: 3, name: "Entity", title: "Entity", groups: [], fields: [{ key: "number-1", title: "Estimate", type: "number" }] },
      { status: init.method === "POST" ? 201 : 200 });
  });
  const handler = createPlakyHttpHandler({ ...options, mode: "all" });
  t.after(handler.close);
  // JSON.parse reads the literal 1e999 as Infinity, so no client-side serializer is involved.
  const call = async (name, args, literal = "1e999") => {
    const { headers, body } = rpc("tools/call", { name, arguments: args });
    const sent = body.replaceAll('"1e999"', literal);
    assert.notEqual(sent, body);
    const response = await handler.fetch(post(headers, sent));
    assert.equal(response.status, 200);
    return JSON.parse(await response.text()).result;
  };
  const board = { spaceId: "1", boardId: "2" };
  const updates = { ...board, updates: [{ itemId: "3", body: { Estimate: 1 } }, { itemId: "4", body: { Estimate: { nested: ["1e999"] } } }] };
  const create = { ...board, body: { title: "t", fields: { Estimate: "1e999" } } };
  const field = { ...board, itemId: "3", itemFieldKey: "number-1", body: { value: "1e999" } };
  const refused = /NaN or Infinity/;

  for (const [workflowId, input] of [["items.updateFields", updates], ["items.bulkUpdate", updates], ["items.create", create]]) {
    const plan = await call("plaky_plan_mutation", { workflowId, input });
    assert.equal(plan.isError, true, workflowId);
    assert.equal(plan.structuredContent, undefined, workflowId);
    assert.match(plan.content[0].text, refused, workflowId);
    for (const dryRun of [true, false]) {
      const { error } = (await call("plaky_execute_mutation_workflow", { workflowId, input, dryRun })).structuredContent;
      assert.match(error.message, refused, workflowId);
      assert.deepEqual([error.attempted, error.mayHaveCommitted, error.phase, error.receipts.map(receipt => receipt.attempted)],
        [false, false, "preflight", [false]], workflowId);
    }
  }
  for (const [name, args] of [["plaky_update_item_field", field],
    ["plaky_update_item_fields", { ...board, itemId: "3", body: { "number-1": "1e999" } }],
    ["plaky_create_item", { ...board, body: { title: "t", fields: { "number-1": "1e999" } } }]]) {
    const { error } = (await call(name, args)).structuredContent;
    assert.match(error.message, refused, name);
    assert.deepEqual(error.receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted]), [["failed", false, false]], name);
  }
  assert.match((await call("plaky_list_items", { ...board, page: "1e999" })).content[0].text, /expected number, received Infinity/);
  assert.deepEqual(writes, []);

  // A finite integer-valued double beyond 2^53 is refused too: JSON cannot have carried it exactly.
  const unsafe = (await call("plaky_update_item_field", field, "1e308")).structuredContent.error;
  assert.deepEqual(unsafe.receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted]), [["failed", false, false]]);
  assert.deepEqual(writes, []);

  for (const [literal, body] of [["1.5e3", '{"value":1500}'], ["0.25", '{"value":0.25}'], ["null", '{"value":null}']]) {
    assert.equal((await call("plaky_update_item_field", field, literal)).structuredContent.receipts[0].status, "completed");
    assert.equal(writes.pop(), `PATCH /v1/public/spaces/1/boards/2/items/3/fields/number-1 ${body}`);
  }
});

test("a client disconnect during target resolution aborts the read and dispatches no write", { timeout: 5000 }, async t => {
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0 });
  t.after(server.close);
  const reading = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const calls = mockUpstream(t, init => new Promise((_, reject) => {
    reading.resolve();
    init.signal.addEventListener("abort", () => { aborted.resolve(); reject(init.signal.reason); }, { once: true });
  }));
  const byTitle = { ...commentWrite, arguments: { ...commentWrite.arguments,
    input: { ...commentWrite.arguments.input, spaceId: "Fixture space", boardId: "Fixture board" } } };
  const { headers, body } = rpc("tools/call", byTitle);
  const { req, response } = send(server, { headers, chunks: [body] });
  response.catch(() => undefined);
  await reading.promise;
  req.destroy();
  await aborted.promise;
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(calls.map(init => init.method), ["GET"]);
});

test("TRACE is refused as a disallowed method with or without credentials", async t => {
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0 });
  t.after(server.close);
  for (const headers of [{}, { authorization: "Bearer " + token }]) {
    const response = await send(server, { method: "TRACE", headers }).response;
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, "POST");
    checkHeaders({ headers: new Headers(response.headers) });
    assert.deepEqual(JSON.parse(response.text), { error: "Method not allowed" });
  }
});

test("shutdown lets a dispatched write finish and delivers its receipt", { timeout: 5000 }, async t => {
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0 });
  t.after(server.close);
  const direct = fetch;
  const client = await connect(t, server.url, direct);
  const dispatched = Promise.withResolvers();
  const release = Promise.withResolvers();
  let abortedInFlight;
  const calls = mockUpstream(t, async init => {
    dispatched.resolve();
    await release.promise;
    abortedInFlight = init.signal.aborted;
    return Response.json({ id: "42" });
  });
  const pending = client.callTool(commentWrite);
  await dispatched.promise;
  const closing = server.close();
  await new Promise(resolve => setTimeout(resolve, 100));
  release.resolve();
  const result = await pending;
  assert.notEqual(result.isError, true, result.content[0].text);
  assert.deepEqual([result.structuredContent.receipts[0].status, result.structuredContent.receipts[0].targetIds.commentId],
    ["completed", "42"]);
  assert.equal(abortedInFlight, false);
  await closing;
  assert.equal(calls.length, 1);
  await assert.rejects(direct(server.url, { method: "POST" }), { name: "TypeError", message: "fetch failed" });
});

test("shutdown does not wait for a listen stream", { timeout: 8000 }, async t => {
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0 });
  t.after(server.close);
  // A listen request that asks for nothing is answered and ended at once.
  const listen = rpc("subscriptions/listen", { notifications: { toolsListChanged: true } });
  const stream = Promise.withResolvers();
  const listening = nodeRequest(server.url, { method: "POST", headers: listen.headers }, stream.resolve);
  listening.on("error", () => undefined);
  listening.end(listen.body);
  const opened = await stream.promise;
  let ended = false;
  opened.on("error", () => undefined).on("end", () => { ended = true; }).resume();
  assert.equal(opened.statusCode, 200);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(ended, false);
  const started = performance.now();
  await server.close();
  assert.ok(performance.now() - started < MCP_HTTP_SHUTDOWN_GRACE_MS / 2, "the shutdown waited for the stream");
});

test("shutdown aborts a hung write at the grace deadline beside a listen stream", { timeout: 5000 }, async t => {
  const server = await startPlakyHttpServer({ ...options, host: "127.0.0.1", port: 0 });
  t.after(server.close);
  // A listen request that asks for nothing is answered and ended at once.
  const listen = rpc("subscriptions/listen", { notifications: { toolsListChanged: true } });
  const stream = Promise.withResolvers();
  const listening = nodeRequest(server.url, { method: "POST", headers: listen.headers }, stream.resolve);
  listening.on("error", () => undefined);
  listening.end(listen.body);
  const opened = await stream.promise;
  opened.on("error", () => undefined);
  assert.equal(opened.statusCode, 200);
  assert.match(opened.headers["content-type"], /^text\/event-stream/);

  const dispatched = Promise.withResolvers();
  const calls = mockUpstream(t, init => new Promise((_, reject) => {
    dispatched.resolve();
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  }));
  const { headers, body } = rpc("tools/call", commentWrite);
  const disguised = await send(server, { headers: { ...headers, "mcp-method": "subscriptions/listen" }, chunks: [body] }).response;
  assert.equal(disguised.status, 400);
  assert.equal(calls.length, 0);
  const outcome = send(server, { headers, chunks: [body] }).response.then(() => "response", () => "disconnected");
  await dispatched.promise;

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let closed = false;
  const closing = server.close().then(() => { closed = true; });
  t.mock.timers.tick(MCP_HTTP_SHUTDOWN_GRACE_MS - 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  assert.equal(calls[0].signal.aborted, false);
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  await closing;
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(await outcome, "disconnected");
  assert.equal(calls.length, 1);
});

// One connection, several requests. These use a fixture Plaky upstream and raw sockets, because an HTTP client
// library neither pipelines nor writes the next request in the same tick as the previous response's last byte.
const createdItem = { status: 201, body: { id: "7" } };
const itemsPath = "POST /v1/public/spaces/1/boards/2/items";
const itemWrite = rpc("tools/call", { name: "plaky_create_item", arguments: { spaceId: "1", boardId: "2", body: {} } });
const spaceRead = rpc("tools/call", { name: "plaky_get_space", arguments: { spaceId: "1" } });
const spaceReply = entry => entry.line.startsWith("GET") ? { status: 200, body: { id: "1", name: "Fixture" } } : createdItem;

async function connectionFixture(t, reply = () => createdItem, extra = {}) {
  const requests = [];
  const waiting = [];
  const upstream = createServer((req, res) => {
    const aborted = Promise.withResolvers();
    const entry = { line: `${req.method} ${new URL(req.url, "http://plaky.test").pathname}`, aborted: aborted.promise };
    res.on("close", () => { if (!res.writableFinished) aborted.resolve(); });
    requests.push(entry);
    for (const wake of waiting.splice(0)) wake();
    req.resume().on("end", async () => {
      const { status, body } = await reply(entry);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const server = await startPlakyHttpServer({ ...options, mode: "all", host: "127.0.0.1", port: 0, maxRequestBodySize: 2048,
    serverURL: `http://127.0.0.1:${upstream.address().port}`, ...extra });
  t.after(server.close);
  return {
    server,
    wire: () => requests.map(entry => entry.line),
    async arrival(index) {
      while (requests.length <= index) await new Promise(wake => waiting.push(wake));
      return requests[index];
    },
  };
}

function rawRequest(server, { headers, body }, extra = {}, payload = body) {
  const all = { host: `127.0.0.1:${server.port}`, ...headers, "content-length": Buffer.byteLength(body), ...extra };
  const lines = Object.entries(all).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}\r\n`);
  return `POST ${server.path} HTTP/1.1\r\n${lines.join("")}\r\n${payload}`;
}

function chunkedRequest(server, call, payload) {
  return rawRequest(server, call, { "content-length": undefined, "transfer-encoding": "chunked" }, payload);
}

function overLimitChunked(server, call) {
  const parts = [call.body, " ".repeat(2049 - Buffer.byteLength(call.body))];
  return chunkedRequest(server, call, parts.map(part => `${part.length.toString(16)}\r\n${part}\r\n`).join("") + "0\r\n\r\n");
}

const badChunk = (server, call) => chunkedRequest(server, call, "not-a-chunk-size\r\n");

function takeResponse(buffer) {
  const split = buffer.indexOf("\r\n\r\n");
  if (split < 0) return undefined;
  const [statusLine, ...lines] = buffer.slice(0, split).split("\r\n");
  const headers = Object.fromEntries(lines.map(line => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
  let at = split + 4;
  let text = "";
  if (headers["transfer-encoding"] === "chunked") {
    for (let size = -1; size !== 0; at += size + 2) {
      const end = buffer.indexOf("\r\n", at);
      if (end < 0) return undefined;
      size = Number.parseInt(buffer.slice(at, end), 16);
      at = end + 2;
      if (buffer.length < at + size + 2) return undefined;
      text += buffer.slice(at, at + size);
    }
  } else {
    const size = Number(headers["content-length"] ?? 0);
    if (buffer.length < at + size) return undefined;
    text = buffer.slice(at, at + size);
    at += size;
  }
  return { response: { status: Number(statusLine.split(" ")[1]), headers, text }, rest: buffer.slice(at) };
}

function rawConnection(t, server, onResponse) {
  const socket = openSocket(server.port, "127.0.0.1");
  t.after(() => socket.destroy());
  const responses = [];
  const closed = Promise.withResolvers();
  let buffer = "";
  socket.setEncoding("latin1");
  socket.on("data", part => {
    buffer += part;
    for (let taken; (taken = takeResponse(buffer)) !== undefined;) {
      buffer = taken.rest;
      responses.push(taken.response);
      onResponse?.(taken.response);
    }
  });
  socket.on("error", () => undefined);
  socket.on("close", () => closed.resolve(responses));
  return { socket, closed: closed.promise };
}

const receiptStatus = response => JSON.parse(response.text).result.structuredContent.receipts[0].status;

async function writeOnNewConnection(t, server) {
  const done = Promise.withResolvers();
  const { socket } = rawConnection(t, server, done.resolve);
  socket.write(rawRequest(server, itemWrite));
  const response = await done.promise;
  socket.destroy();
  assert.deepEqual([response.status, receiptStatus(response)], [200, "completed"]);
}

function checkPipelineRefusal(response) {
  assert.equal(response.status, 400);
  assert.equal(response.headers.connection, "close");
  checkHeaders({ headers: new Headers(response.headers) });
  assert.deepEqual(JSON.parse(response.text), { error: "Pipelined requests are not supported" });
}

test("a write pipelined behind a response that closes the connection sends no Plaky request", { timeout: 15000 }, async t => {
  const held = [];
  const fixture = await connectionFixture(t, undefined, { authToken: undefined, tokenVerifier: async value => {
    await held.shift()?.promise;
    return value === token ? { token: value, clientId: "fixture", scopes: [] } : undefined;
  } });
  const { server } = fixture;
  // The first exchange also opens the pooled upstream connection, so a later dispatch reaches the fixture at once.
  await writeOnNewConnection(t, server);
  const expected = [itemsPath];
  for (const [label, first, status] of [
    ["chunked body over the limit, admitted slowly", overLimitChunked(server, itemWrite), 413],
    // The listener answers, then discards this upload and refuses the write it parses behind it.
    ["declared body over the limit, write in a later read", rawRequest(server, itemWrite, { "content-length": 200000 }, "x".repeat(200000)), 413],
    ["unsupported Expect", rawRequest(server, itemWrite, { expect: "fixture" }), 417],
  ]) {
    const admitted = Promise.withResolvers();
    if (status === 413) held.push(admitted);
    const { socket, closed } = rawConnection(t, server);
    socket.write(first + rawRequest(server, itemWrite));
    if (status === 413) await Promise.race([fixture.arrival(expected.length), delay(150)]);
    admitted.resolve();
    const responses = await closed;
    if (status !== undefined) assert.deepEqual(responses.map(response => response.status), [status], label);
    await writeOnNewConnection(t, server);
    expected.push(itemsPath);
    assert.deepEqual(fixture.wire(), expected, label);
  }
});

test("a dispatched write keeps its receipt when another request is pipelined behind it", { timeout: 15000 }, async t => {
  let hold;
  const fixture = await connectionFixture(t, async () => { await hold.promise; return createdItem; });
  const { server } = fixture;
  const write = rawRequest(server, itemWrite);
  let dispatched = 0;
  for (const [label, second, refused] of [
    ["chunked body over the limit", overLimitChunked(server, itemWrite), true],
    ["second write", write, true],
    ["other route", write.replace(server.path, "/other"), true],
    ["malformed body", badChunk(server, itemWrite), true],
    ["malformed request", "NOT HTTP\r\n\r\n", false],
  ]) {
    hold = Promise.withResolvers();
    const { socket, closed } = rawConnection(t, server);
    socket.write(write + second);
    await fixture.arrival(dispatched++);
    hold.resolve();
    // The listener closes the connection itself, well inside the 5 second keep-alive timeout.
    const responses = await Promise.race([closed, delay(2000, undefined, { ref: false })]);
    assert.ok(responses, `${label}: the connection was left open`);
    const [first, ...rest] = responses;
    assert.deepEqual([first?.status, first && receiptStatus(first)], [200, "completed"], label);
    assert.equal(rest.length, refused ? 1 : 0, label);
    if (refused) checkPipelineRefusal(rest[0]);
    assert.deepEqual(fixture.wire(), Array(dispatched).fill(itemsPath), label);
  }
});

test("a malformed body on a connection's only request is still answered 400 at once", { timeout: 15000 }, async t => {
  const fixture = await connectionFixture(t);
  const { server } = fixture;
  for (const [label, text] of [["no request", "NOT HTTP\r\n\r\n"], ["bad chunk size", badChunk(server, itemWrite)]]) {
    const { socket, closed } = rawConnection(t, server);
    socket.write(text);
    const responses = await Promise.race([closed, delay(2000, undefined, { ref: false })]);
    assert.ok(responses, `${label}: the connection was left open`);
    assert.deepEqual(responses.map(response => [response.status, response.headers.connection, response.text]), [[400, "close", ""]], label);
    checkHeaders({ headers: new Headers(responses[0].headers) });
  }
  assert.deepEqual(fixture.wire(), []);
});

test("a pipelined pair of reads answers the first and refuses the second", { timeout: 15000 }, async t => {
  const fixture = await connectionFixture(t, spaceReply);
  const { server } = fixture;
  const { socket, closed } = rawConnection(t, server);
  socket.write(rawRequest(server, spaceRead) + rawRequest(server, spaceRead));
  const [first, ...rest] = await closed;
  assert.equal(first.status, 200);
  assert.equal(JSON.parse(first.text).result.isError, undefined, first.text);
  assert.equal(rest.length, 1);
  checkPipelineRefusal(rest[0]);
  assert.deepEqual(fixture.wire(), ["GET /v1/public/spaces/1"]);
});

test("sequential keep-alive requests on one connection are all served", { timeout: 15000 }, async t => {
  const fixture = await connectionFixture(t, spaceReply);
  const { server } = fixture;
  const calls = Array.from({ length: 40 }, (_, index) => index % 2 === 0 ? spaceRead : itemWrite);
  const finished = Promise.withResolvers();
  const responses = [];
  // Each next request is written in the same tick as the previous response's last byte arrives.
  const { socket, closed } = rawConnection(t, server, response => {
    responses.push(response);
    if (responses.length < calls.length) socket.write(rawRequest(server, calls[responses.length]));
    else finished.resolve();
  });
  socket.write(rawRequest(server, calls[0]));
  await Promise.race([finished.promise, closed]);
  assert.deepEqual(responses.map(response => response.status), calls.map(() => 200));
  for (const [index, response] of responses.entries()) {
    if (calls[index] === itemWrite) assert.equal(receiptStatus(response), "completed");
    else assert.equal(JSON.parse(response.text).result.isError, undefined, response.text);
  }
  assert.deepEqual(fixture.wire(), calls.map(call => call === itemWrite ? itemsPath : "GET /v1/public/spaces/1"));
  assert.equal(socket.readyState, "open");
});

test("a pipelined request body does not hide the earlier request's disconnect", { timeout: 15000 }, async t => {
  const fixture = await connectionFixture(t, entry => entry.line.startsWith("GET") ? new Promise(() => undefined) : createdItem);
  const { server } = fixture;
  const byTitle = rpc("tools/call", { name: "plaky_execute_mutation_workflow",
    arguments: { workflowId: "items.create", input: { space: "Fixture space", board: "Fixture board", body: {} }, dryRun: false } });
  const { socket } = rawConnection(t, server);
  socket.write(rawRequest(server, byTitle) + rawRequest(server, itemWrite, { "content-length": 1 << 20 }, "x".repeat(1 << 20)));
  const resolving = await fixture.arrival(0);
  socket.destroy();
  await resolving.aborted;
  await writeOnNewConnection(t, server);
  assert.deepEqual(fixture.wire(), ["GET /v1/public/spaces", itemsPath]);
});
