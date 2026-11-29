import assert from "node:assert/strict";
import { request as nodeRequest } from "node:http";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import {
  createPlakyHttpHandler, startPlakyHttpServer, MAX_MCP_HTTP_BODY_BYTES,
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
