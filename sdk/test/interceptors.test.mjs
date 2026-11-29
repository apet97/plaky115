import assert from "node:assert/strict";
import { test } from "node:test";
import { PlakyClient, PlakyError } from "../esm/index.js";

test("request interceptor can rewrite URL before fetch", async () => {
  let lastUrl;
  globalThis.fetch = async (url) => {
    lastUrl = url.toString();
    return new Response(JSON.stringify({ data: [], hasMore: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = new PlakyClient({
    apiKey: "test-api-key",
    serverURL: "https://example.test",
    interceptors: {
      request({ url, init }) {
        return { url: url + "&injected=1", init };
      },
    },
  });
  await client.spaces.list({ page: 1 });
  assert.match(lastUrl, /injected=1/);
});

test("response interceptor sees status code and body", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: [{ payload: 42 }], hasMore: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  let observed;
  const client = new PlakyClient({
    apiKey: "test-api-key",
    serverURL: "https://example.test",
    interceptors: {
      response({ response, body, operationId }) {
        observed = { status: response.status, body, operationId };
      },
    },
  });
  await client.spaces.list();
  assert.equal(observed.status, 200);
  assert.deepEqual(observed.body, { data: [{ payload: 42 }], hasMore: false });
  assert.equal(observed.operationId, "listSpaces");
});

for (const [method, replacement] of [["GET", "POST"], ["PATCH", "GET"]]) {
  test(`request interceptors cannot rewrite ${method} to ${replacement} before dispatch`, async t => {
    const fetch = t.mock.fn(() => Response.json({}));
    const onBeforeDispatch = t.mock.fn();
    const client = new PlakyClient({
      apiKey: "fixture",
      interceptors: { request: ({ url, init }) => ({ url, init: { ...init, method: replacement } }) },
      fetch,
    });
    await assert.rejects(client.request({ method, path: "/fixture" }, { onBeforeDispatch }), {
      constructor: PlakyError, message: "Request interceptor cannot change HTTP method.",
    });
    assert.equal(onBeforeDispatch.mock.callCount(), 0);
    assert.equal(fetch.mock.callCount(), 0);
  });
}

test("a later GET attempt rewritten to PUT consumes no further retries", async () => {
  const methods = [];
  const client = new PlakyClient({
    apiKey: "test-api-key",
    maxRetries: 3,
    interceptors: { request: ({ url, init }) => ({ url, init: { ...init, method: methods.length ? "put" : undefined } }) },
    fetch: async (_url, init) => {
      methods.push(init.method);
      return new Response("{}", { status: 503, headers: { "retry-after": "0" } });
    },
  });
  await assert.rejects(client.users.me(), /Request interceptor cannot change HTTP method/);
  assert.deepEqual(methods, ["GET"]);
});
