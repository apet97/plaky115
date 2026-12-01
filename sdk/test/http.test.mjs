import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { inspect } from "node:util";
import { test } from "node:test";
import { request, requestWithResponse } from "../esm/runtime/http.js";
import {
  classify,
  PlakyAbortError,
  PlakyApiError,
  PlakyConflictError,
  PlakyConnectionError,
  PlakyDecodeError,
  PlakyPermissionError,
  PlakyResponseTooLargeError,
  PlakyNotFoundError,
  PlakyRateLimitError,
  PlakyServerError,
  PlakyTimeoutError,
  PlakyUnprocessableEntityError,
  PlakyAuthError,
} from "../esm/runtime/errors.js";

test("raw transport rejects remote HTTP and invalid overrides before fetch", async () => {
  let calls = 0;
  const fetch = async () => { calls++; return new Response("{}"); };
  for (const options of [
    { serverURL: "http://example.test", timeoutMs: 1 },
    { serverURL: "https://example.test", timeoutMs: Number.POSITIVE_INFINITY },
    { serverURL: "https://example.test", maxRetries: 1.5 },
  ]) {
    await assert.rejects(
      request({ method: "GET", path: "/v1/public/spaces" }, { apiKey: "test-api-key", fetch, ...options }),
    );
  }
  assert.equal(calls, 0);
});

test("transport forces manual redirects and prevents interceptor origin changes", async () => {
  let captured;
  const fetch = async (_url, init) => {
    captured = init;
    return new Response("", { status: 302, headers: { location: "https://other.test/" } });
  };
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/public/spaces" },
      {
        apiKey: "test-api-key",
        serverURL: "https://example.test",
        fetch,
        interceptors: { request: async ({ init }) => ({ url: "https://example.test/redirect", init: { ...init, redirect: "follow" } }) },
      },
    ),
    (error) => error instanceof PlakyApiError && error.status === 302,
  );
  assert.equal(captured.redirect, "manual");

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/public/spaces" },
      {
        apiKey: "test-api-key",
        serverURL: "https://example.test",
        fetch,
        interceptors: { request: async ({ init }) => ({ url: "https://other.test/", init }) },
      },
    ),
    /trusted server origin/,
  );
});

test("buffered success and error responses enforce the configured byte limit", async () => {
  for (const status of [200, 400]) {
    await assert.rejects(
      request(
        { method: "GET", path: "/v1/public/spaces" },
        {
          apiKey: "test-api-key",
          serverURL: "https://example.test",
          maxResponseBytes: 4,
          fetch: async () => new Response("12345", { status }),
        },
      ),
      (error) => error instanceof PlakyResponseTooLargeError && error.limit === 4,
    );
  }
});

test("oversized streamed responses cancel the body reader", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(5)); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/public/spaces" },
      {
        apiKey: "test-api-key",
        serverURL: "https://example.test",
        maxResponseBytes: 4,
        fetch: async () => new Response(body),
      },
    ),
    PlakyResponseTooLargeError,
  );
  assert.equal(cancelled, true);
});

test("streaming responses bypass the buffer limit", async () => {
  const stream = await request(
    { method: "GET", path: "/v1/public/spaces", responseType: "stream" },
    {
      apiKey: "test-api-key",
      serverURL: "https://example.test",
      maxResponseBytes: 1,
      fetch: async () => new Response("larger than one byte"),
    },
  );
  assert.ok(stream instanceof ReadableStream);
});

test("request builds url, sends auth header, parses JSON", async () => {
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: url.toString(), init };
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const result = await request(
    { method: "GET", path: "/v1/public/spaces", query: { page: 1 }, operationId: "listSpaces" },
    { apiKey: "test-api-key", serverURL: "https://example.test" },
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(new Headers(captured.init.headers).get("x-api-key"), "test-api-key");
  assert.match(captured.url, /\/v1\/public\/spaces\?page=1$/);
});

test("non-2xx body becomes typed error (404 → NotFound)", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: "nope" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/missing", operationId: "x" },
      { apiKey: "test-api-key", serverURL: "https://example.test" },
    ),
    (err) => err instanceof PlakyNotFoundError && err.status === 404,
  );
});

test("429 carries retry-after as ms", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: "rate" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "2" },
    });
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/limited", operationId: "x" },
      { apiKey: "test-api-key", serverURL: "https://example.test" },
    ),
    (err) => err instanceof PlakyRateLimitError && err.retryAfterMs === 2000,
  );
});

test("422 → UnprocessableEntityError", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: "invalid" }), {
      status: 422,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    request(
      { method: "POST", path: "/v1/x", body: {}, operationId: "x" },
      { apiKey: "test-api-key", serverURL: "https://example.test" },
    ),
    (err) => err instanceof PlakyUnprocessableEntityError,
  );
});

test("401 → AuthError", async () => {
  globalThis.fetch = async () =>
    new Response("", { status: 401 });
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/x", operationId: "x" },
      { apiKey: "test-api-key", serverURL: "https://example.test" },
    ),
    (err) => err instanceof PlakyAuthError,
  );
});

test("403, 409, and 500 map to specific typed errors", async () => {
  const cases = [
    [403, PlakyPermissionError],
    [409, PlakyConflictError],
    [500, PlakyServerError],
  ];

  for (const [status, ErrorClass] of cases) {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: `status ${status}` }), {
        status,
        headers: { "content-type": "application/json" },
      });

    await assert.rejects(
      request(
        { method: "GET", path: "/v1/x", operationId: "x" },
        { apiKey: "test-api-key", serverURL: "https://example.test" },
      ),
      (err) => err instanceof ErrorClass,
    );
  }
});

test("error exposes method url headers body requestId and nested code", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { message: "nested", code: "E_NESTED" } }), {
      status: 400,
      headers: { "content-type": "application/json", "x-request-id": "req_123" },
    });

  await assert.rejects(
    request(
      { method: "POST", path: "/v1/x", body: { a: 1 }, operationId: "x" },
      { apiKey: "test-api-key", serverURL: "https://example.test" },
    ),
    (err) =>
      err instanceof PlakyApiError &&
      err.method === "POST" &&
      err.url === "https://example.test/v1/x" &&
      err.headers.get("x-request-id") === "req_123" &&
      err.requestId === "req_123" &&
      err.code === "E_NESTED" &&
      err.body?.error?.message === "nested",
  );
});

test("normalizes RFC, validation, and legacy problem envelopes without changing raw body", async () => {
  const cases = [
    {
      status: 422,
      body: { type: "https://example.test/problem", title: "Invalid input", detail: "bad field", instance: "/requests/1" },
      check: (err) => err.problem?.family === "rfc7807" && err.problem.detail === "bad field" && err.message === "bad field",
    },
    {
      status: 400,
      body: { errorCode: 17, errorLabel: "VALIDATION_FAILED", violations: [{ fieldName: "title", message: "required" }] },
      check: (err) => err.problem?.family === "validation" && err.problem.code === 17 && err.problem.label === "VALIDATION_FAILED" && err.message === "VALIDATION_FAILED",
    },
    {
      status: 500,
      body: { message: "top-level", error: { message: "nested" } },
      check: (err) => err.problem?.family === "legacy" && err.message === "top-level",
    },
  ];

  for (const testCase of cases) {
    globalThis.fetch = async () => new Response(JSON.stringify(testCase.body), { status: testCase.status });
    await assert.rejects(
      request({ method: "GET", path: "/v1/problem", operationId: "problem" }, { apiKey: "test-api-key", serverURL: "https://example.test" }),
      (err) => err instanceof PlakyApiError && testCase.check(err) && assert.deepEqual(err.body, testCase.body) === undefined,
    );
  }
});

test("each observed error body lands in its own problem family", async () => {
  const violations = [{ fieldName: "title", message: "must not be blank" }];
  const cases = [
    {
      name: "domain 404",
      status: 404,
      body: JSON.stringify({ errorCode: 1404, errorLabel: "ITEM_NOT_FOUND", message: "Item not found.", status: 404 }),
      problem: { family: "domain", status: 404, message: "Item not found.", code: 1404, label: "ITEM_NOT_FOUND" },
      code: 1404,
    },
    {
      name: "domain 400",
      status: 400,
      body: JSON.stringify({ errorCode: 1400, errorLabel: "ILLEGAL_ATTRIBUTE_VALUE", message: "Illegal value.", status: 400 }),
      problem: { family: "domain", status: 400, message: "Illegal value.", code: 1400, label: "ILLEGAL_ATTRIBUTE_VALUE" },
      code: 1400,
    },
    {
      name: "domain without a message",
      status: 403,
      body: JSON.stringify({ errorCode: 1403, errorLabel: "FORBIDDEN" }),
      problem: { family: "domain", status: 403, message: "FORBIDDEN", code: 1403, label: "FORBIDDEN" },
      code: 1403,
    },
    {
      name: "validation",
      status: 400,
      body: JSON.stringify({ errorCode: 1000, errorLabel: "INVALID_ARGUMENT", violations }),
      problem: { family: "validation", status: 400, message: "INVALID_ARGUMENT", code: 1000, label: "INVALID_ARGUMENT", violations },
      code: 1000,
    },
    {
      name: "problem details",
      status: 400,
      body: JSON.stringify({ detail: "Failed to convert 'itemId'.", instance: "/v1/public/spaces/1", status: 400, title: "Bad Request" }),
      problem: {
        family: "rfc7807", status: 400, message: "Failed to convert 'itemId'.",
        title: "Bad Request", detail: "Failed to convert 'itemId'.", instance: "/v1/public/spaces/1",
      },
      code: undefined,
    },
    { name: "empty", status: 502, body: "", problem: { family: "unknown", status: 502, message: "HTTP 502" }, code: undefined },
    {
      name: "text",
      status: 503,
      body: "<html>Service Unavailable</html>",
      problem: { family: "unknown", status: 503, message: "<html>Service Unavailable</html>" },
      code: undefined,
    },
  ];

  for (const testCase of cases) {
    const fetch = async () => new Response(testCase.body, { status: testCase.status });
    await assert.rejects(
      request({ method: "POST", path: "/v1/problem", operationId: "problem" }, { apiKey: "test-api-key", serverURL: "https://example.test", fetch }),
      (err) => {
        assert.ok(err instanceof PlakyApiError, testCase.name);
        assert.deepEqual(err.problem, testCase.problem, testCase.name);
        assert.equal(err.message, testCase.problem.message, testCase.name);
        assert.equal(err.code, testCase.code, testCase.name);
        return true;
      },
    );
  }
});

test("error presentation is redacted and bounded while raw body remains available", async () => {
  const secret = ["plk", "_abcdefghijklmnopqrstuvwxyz"].join("");
  const detail = `${secret}${"x".repeat(2_000)}`;
  const body = { detail };
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 500 });

  await assert.rejects(
    request({ method: "GET", path: "/v1/problem", operationId: "problem" }, { apiKey: "test-api-key", serverURL: "https://example.test" }),
    (err) => err instanceof PlakyServerError
      && !err.message.includes(secret)
      && err.message.length <= 1_024
      && err.body?.detail === detail
      && err.problem?.detail !== detail,
  );
});

test("custom fetch is used instead of global fetch", async () => {
  globalThis.fetch = async () => {
    throw new Error("global fetch should not be used");
  };

  const result = await request(
    { method: "GET", path: "/v1/custom", operationId: "x" },
    {
      apiKey: "test-api-key",
      serverURL: "https://example.test",
      fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    },
  );

  assert.deepEqual(result, { ok: true });
});

test("async api key and header providers resolve for each request", async () => {
  let apiKeyCalls = 0;
  let headerCalls = 0;
  const seen = [];

  globalThis.fetch = async (_url, init) => {
    seen.push(new Headers(init.headers));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const opts = {
    apiKey: async () => `test-api-key-${++apiKeyCalls}`,
    serverURL: "https://example.test",
    headers: async () => ({ "X-Request-Number": String(++headerCalls) }),
  };

  await request({ method: "GET", path: "/v1/a", operationId: "a" }, opts);
  await request({ method: "GET", path: "/v1/b", operationId: "b" }, opts);

  assert.equal(seen[0].get("x-api-key"), "test-api-key-1");
  assert.equal(seen[1].get("x-api-key"), "test-api-key-2");
  assert.equal(seen[0].get("x-request-number"), "1");
  assert.equal(seen[1].get("x-request-number"), "2");
});

test("invalid dynamic api key fails before fetch", async () => {
  let fetchCalls = 0;
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/a", operationId: "a" },
      {
        apiKey: async () => "   ",
        serverURL: "https://example.test",
        fetch: async () => {
          fetchCalls++;
          return new Response("{}");
        },
      },
    ),
    /api key/i,
  );
  assert.equal(fetchCalls, 0);
});

test("requestWithResponse returns metadata and data", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true }), {
      status: 201,
      headers: { "content-type": "application/json", "x-request-id": "req_meta" },
    });

  const response = await requestWithResponse(
    { method: "GET", path: "/v1/meta", operationId: "x" },
    { apiKey: "test-api-key", serverURL: "https://example.test" },
  );

  assert.deepEqual(response.data, { ok: true });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-request-id"), "req_meta");
  assert.equal(response.requestId, "req_meta");
});

test("responseType text bytes and void parse correctly", async () => {
  globalThis.fetch = async (_url, init) => {
    const method = init.method;
    if (method === "DELETE") return new Response(null, { status: 204 });
    return new Response(method === "PATCH" ? "abc" : "hello", { status: 200 });
  };

  const text = await request(
    { method: "GET", path: "/v1/text", operationId: "text", responseType: "text" },
    { apiKey: "test-api-key", serverURL: "https://example.test" },
  );
  const bytes = await request(
    { method: "PATCH", path: "/v1/bytes", operationId: "bytes", responseType: "bytes", body: "x", },
    { apiKey: "test-api-key", serverURL: "https://example.test", idempotencyKey: "idem" },
  );
  const empty = await request(
    { method: "DELETE", path: "/v1/void", operationId: "void", responseType: "void" },
    { apiKey: "test-api-key", serverURL: "https://example.test", idempotencyKey: "idem" },
  );

  assert.equal(text, "hello");
  assert.deepEqual([...bytes], [97, 98, 99]);
  assert.equal(empty, undefined);
});

test("FormData body does not set JSON content type", async () => {
  let headers;
  globalThis.fetch = async (_url, init) => {
    headers = new Headers(init.headers);
    return new Response("{}", { status: 200 });
  };

  const body = new FormData();
  body.set("file", "value");
  await request(
    { method: "POST", path: "/v1/form", body, operationId: "form" },
    { apiKey: "test-api-key", serverURL: "https://example.test", idempotencyKey: "idem" },
  );

  assert.equal(headers.get("content-type"), null);
});

test("query values encode arrays and dates", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = url.toString();
    return new Response("{}", { status: 200 });
  };

  await request(
    {
      method: "GET",
      path: "/v1/query",
      query: { q: "a b", tag: ["x/y", "z"], at: new Date("2026-05-25T00:00:00.000Z") },
      operationId: "query",
    },
    { apiKey: "test-api-key", serverURL: "https://example.test" },
  );

  const url = new URL(captured);
  assert.equal(url.searchParams.get("q"), "a b");
  assert.deepEqual(url.searchParams.getAll("tag"), ["x/y", "z"]);
  assert.equal(url.searchParams.get("at"), "2026-05-25T00:00:00.000Z");
});

test("timeout throws PlakyTimeoutError", async () => {
  const fetchNever = async (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/slow", operationId: "slow" },
      { apiKey: "test-api-key", serverURL: "https://example.test", timeoutMs: 1, fetch: fetchNever },
    ),
    (err) => err instanceof PlakyTimeoutError,
  );
});

test("timeout governs a success body that stalls after response headers", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() { cancelled = true; },
  });

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/stalled-body", operationId: "stalledBody" },
      { apiKey: "test-api-key", serverURL: "https://example.test", timeoutMs: 5, fetch: async () => new Response(body) },
    ),
    (err) => err instanceof PlakyTimeoutError,
  );
  assert.equal(cancelled, true);
});

test("timeout governs an error body and response interceptor", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() { cancelled = true; },
  });

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/stalled-error", operationId: "stalledError" },
      { apiKey: "test-api-key", serverURL: "https://example.test", timeoutMs: 5, fetch: async () => new Response(body, { status: 500 }) },
    ),
    (err) => err instanceof PlakyTimeoutError,
  );
  assert.equal(cancelled, true);

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/stalled-interceptor", operationId: "stalledInterceptor" },
      {
        apiKey: "test-api-key",
        serverURL: "https://example.test",
        timeoutMs: 5,
        fetch: async () => new Response("{}"),
        interceptors: { response: async () => new Promise(() => {}) },
      },
    ),
    (err) => err instanceof PlakyTimeoutError,
  );
});

test("caller abort governs a body read after response headers", async () => {
  const controller = new AbortController();
  const body = new ReadableStream({ pull() { return new Promise(() => {}); } });

  const pending = request(
    { method: "GET", path: "/v1/aborted-body", operationId: "abortedBody" },
    { apiKey: "test-api-key", serverURL: "https://example.test", signal: controller.signal, timeoutMs: 1_000, fetch: async () => new Response(body) },
  );
  setTimeout(() => controller.abort(), 5);

  await assert.rejects(pending, (err) => err instanceof PlakyAbortError);
});

test("external abort throws PlakyAbortError", async () => {
  const controller = new AbortController();
  controller.abort();

  const fetchAborted = async (_url, init) => {
    if (init.signal.aborted) throw new DOMException("aborted", "AbortError");
    return new Response("{}");
  };

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/abort", operationId: "abort" },
      { apiKey: "test-api-key", serverURL: "https://example.test", signal: controller.signal, fetch: fetchAborted },
    ),
    (err) => err instanceof PlakyAbortError,
  );
});

test("a settled request leaves no timer and no abort listener behind", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
  const { signal } = new AbortController();
  const before = timers();
  for (const fetch of [
    async () => new Response("{}", { headers: { "content-type": "application/json" } }),
    async () => new Response("{}", { status: 404 }),
    async () => { throw new TypeError("no connection"); },
  ]) {
    await request({ method: "POST", path: "/x" }, { apiKey: "test-api-key", serverURL: "https://example.test", fetch, signal }).catch(() => undefined);
  }
  assert.equal(timers(), before);
  assert.deepEqual(getEventListeners(signal, "abort"), []);
});

test("rejected fetch throws PlakyConnectionError", async () => {
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/network", operationId: "network" },
      {
        apiKey: "test-api-key",
        serverURL: "https://example.test",
        fetch: async () => {
          throw new TypeError("network down");
        },
      },
    ),
    (err) => err instanceof PlakyConnectionError,
  );
});

test("idempotency key passed through as header on mutations", async () => {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = init;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  await request(
    { method: "POST", path: "/v1/x", body: { a: 1 }, operationId: "x" },
    { apiKey: "test-api-key", serverURL: "https://example.test", idempotencyKey: "test-key-123" },
  );
  assert.equal(new Headers(captured.headers).get("idempotency-key"), "test-key-123");
});

test("maxRetries retries a retryable GET once before succeeding", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ message: "temporary" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await request(
    { method: "GET", path: "/v1/public/spaces", operationId: "listSpaces" },
    { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 1 },
  );

  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 2);
});

test("retry cancels the previous response body before the next GET attempt", async () => {
  let calls = 0;
  let cancelled = false;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      const body = new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode("temporary")); },
        cancel() { cancelled = true; },
      });
      return new Response(body, { status: 500 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  await request(
    { method: "GET", path: "/v1/retry-body", operationId: "retryBody" },
    { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 1 },
  );
  assert.equal(cancelled, true);
  assert.equal(calls, 2);
});

test("maxRetries stops after the configured retry budget", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ message: "temporary" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/public/spaces", operationId: "listSpaces" },
      { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 2 },
    ),
    (err) => err.status === 500,
  );
  assert.equal(calls, 3);
});

test("maxRetries does not retry validation, auth, or not-found responses", async () => {
  for (const status of [400, 401, 404]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ message: "permanent" }), {
        status,
        headers: { "content-type": "application/json" },
      });
    };

    await assert.rejects(
      request(
        { method: "GET", path: "/v1/public/spaces", operationId: "listSpaces" },
        { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 2 },
      ),
    );
    assert.equal(calls, 1, `status ${status} should not be retried`);
  }
});

test("maxRetries does not retry mutations without an idempotency key", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ message: "temporary" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };

  await assert.rejects(
    request(
      { method: "POST", path: "/v1/public/spaces/1/boards/2/items", body: { title: "x" }, operationId: "createItem" },
      { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 2 },
    ),
  );
  assert.equal(calls, 1);
});

test("maxRetries does not retry mutations when an idempotency key is present", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ message: "do not retry" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };

  await assert.rejects(
    request(
      { method: "POST", path: "/v1/public/spaces/1/boards/2/items", body: { title: "x" }, operationId: "createItem" },
      { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 3, idempotencyKey: "idem-1" },
    ),
    PlakyServerError,
  );
  assert.equal(calls, 1);
});

test("malformed 2xx JSON throws PlakyDecodeError and is NOT retried", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("<html>not json</html>", { status: 200, headers: { "content-type": "application/json" } });
  };

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/public/spaces", operationId: "listSpaces" },
      { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 3 },
    ),
    (err) => err instanceof PlakyDecodeError && err.status === 200 && err.cause instanceof SyntaxError,
  );
  assert.equal(calls, 1, "a deterministic decode failure must not be retried");
});

test("a throwing success response interceptor propagates and is NOT retried", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const boom = new Error("interceptor failed");
  await assert.rejects(
    request(
      { method: "GET", path: "/v1/public/spaces", operationId: "listSpaces" },
      {
        apiKey: "test-api-key",
        serverURL: "https://example.test",
        maxRetries: 3,
        interceptors: { response: async () => { throw boom; } },
      },
    ),
    (err) => err === boom,
  );
  assert.equal(calls, 1, "a throwing response interceptor must not trigger a retry of the successful request");
});

test("a thrown timeout is retried then succeeds (retry-on-thrown path)", async () => {
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    calls++;
    if (calls === 1) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const result = await request(
    { method: "GET", path: "/v1/slow", operationId: "slow" },
    { apiKey: "test-api-key", serverURL: "https://example.test", timeoutMs: 5, maxRetries: 1, fetch: fetchImpl },
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 2);
});

test("a thrown connection error is retried then succeeds (retry-on-thrown path)", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) throw new TypeError("network down");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const result = await request(
    { method: "GET", path: "/v1/flaky", operationId: "flaky" },
    { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 1, fetch: fetchImpl },
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 2);
});

test("a thrown connection error on a non-idempotent write is NOT retried", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new TypeError("network down");
  };

  await assert.rejects(
    request(
      { method: "POST", path: "/v1/public/spaces/1/boards/2/items", body: { title: "x" }, operationId: "createItem" },
      { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 2, fetch: fetchImpl },
    ),
    (err) => err instanceof PlakyConnectionError,
  );
  assert.equal(calls, 1, "a write without an idempotency key must not be retried after a thrown error");
});

test("aborting during retry backoff throws PlakyAbortError before the next attempt", async () => {
  const controller = new AbortController();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    setTimeout(() => controller.abort(), 5);
    return new Response(JSON.stringify({ message: "temporary" }), { status: 500, headers: { "content-type": "application/json" } });
  };

  await assert.rejects(
    request(
      { method: "GET", path: "/v1/public/spaces", operationId: "listSpaces" },
      { apiKey: "test-api-key", serverURL: "https://example.test", maxRetries: 2, signal: controller.signal },
    ),
    (err) => err instanceof PlakyAbortError,
  );
  assert.equal(calls, 1, "abort during backoff must stop before the retry fetch");
});

test("void responses discard a streaming body and an already returned stream observes caller cancellation", async () => {
  for (const responseType of ["void", "stream"]) {
    const controller = new AbortController();
    let cancelled = false;
    let fetchSignal;
    const data = await request({ method: "GET", path: "/x", responseType }, {
      apiKey: "test-api-key", serverURL: "https://example.test", signal: controller.signal,
      fetch: async (_url, init) => {
        fetchSignal = init.signal;
        return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
      },
    });
    if (responseType === "void") {
      assert.equal(data, undefined);
    } else {
      const read = data.getReader().read();
      controller.abort();
      await assert.rejects(read, { name: "AbortError" });
      assert.equal(fetchSignal.aborted, true);
    }
    assert.equal(cancelled, true);
  }
});

test("problem presentation redacts API codes, nested metadata and externally supplied problems", () => {
  const secret = "plk_" + "private_test_value";
  const input = { method: "GET", url: "https://example.test", headers: new Headers(), status: 400 };
  const error = classify({ ...input, body: { errorCode: secret, violations: [{ field: secret }] } });
  assert.equal(error.body.errorCode, secret);
  assert.ok(!JSON.stringify(error.problem).includes(secret));
  const problem = { ...error.problem, code: secret, message: secret, label: secret, instance: secret };
  const external = classify({ ...input, problem });
  assert.ok(!JSON.stringify(external.problem).includes(secret));
  assert.ok(!external.message.includes(secret));
});

test("raw request array formatting can override expand and comma-join another parameter", async () => {
  const result = await request({
    method: "GET", path: "/x", query: { expand: ["a", "b"], ids: ["2", "3"] },
    queryArrayFormat: { expand: "repeat", ids: "comma" },
  }, {
    apiKey: "test-api-key", serverURL: "https://example.test",
    fetch: async url => Response.json([...new URL(url).searchParams.entries()]),
  });
  assert.deepEqual(result, [["expand", "a"], ["expand", "b"], ["ids", "2,3"]]);
});

test("API error diagnostics redact token-shaped values and bound the serialized payload", () => {
  const token = ["plk", "test", "secret"].join("_");
  const body = { errorCode: token, detail: token.repeat(2000), nested: { value: token } };
  const error = classify({
    method: "POST", url: "https://example.test", status: 422,
    headers: new Headers({ "request-id": token }), requestId: token, body,
  });
  assert.equal(error.body, body);
  assert.equal(Object.keys(error).includes("body"), false);
  for (const value of [error.code, error.requestId, JSON.stringify(error), inspect(error)]) {
    assert.ok(!value.includes(token));
    assert.match(value, /REDACTED/);
  }
  assert.ok(JSON.stringify(error).length < 5000);
});

test("a failed stream handoff cancels the source even when the interceptor locks the stream", async () => {
  for (const lock of [false, true]) {
    let cancelled = false;
    let reader;
    const stream = new ReadableStream({ cancel() { cancelled = true; } });
    await assert.rejects(request({ method: "GET", path: "/", responseType: "stream" }, {
      apiKey: "fixture", serverURL: "https://example.test",
      fetch: async () => new Response(stream),
      interceptors: { response({ body }) {
        if (lock) reader = body.getReader();
        throw new Error("handoff failed");
      } },
    }), /handoff failed/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cancelled, true);
    reader?.releaseLock();
  }
});

test("dispatch hook runs only after all preflight checks succeed", async () => {
  const events = [];
  const controller = new AbortController();
  const req = { method: "POST", path: "/", body: {} };
  const opts = {
    apiKey: "fixture", serverURL: "https://example.test",
    onBeforeDispatch() { events.push("dispatch"); },
    fetch: async () => { events.push("fetch"); return Response.json({}); },
  };
  const circular = {};
  circular.self = circular;
  await assert.rejects(request({ ...req, body: circular }, opts));
  await assert.rejects(request(req, { ...opts, apiKey: () => { throw new Error("credentials"); } }));
  await assert.rejects(request(req, { ...opts, readOnly: true }));
  await assert.rejects(request(req, { ...opts, interceptors: { request: ({ init }) => ({ url: "https://other.test/", init }) } }));
  await assert.rejects(request(req, { ...opts, signal: controller.signal, interceptors: {
    request(context) { controller.abort(); return context; },
  } }), PlakyAbortError);
  assert.deepEqual(events, []);
  await request(req, opts);
  assert.deepEqual(events, ["dispatch", "fetch"]);
});
