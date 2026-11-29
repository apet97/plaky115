import assert from "node:assert/strict";
import { test } from "node:test";
import { canRetry, parseRetryAfter, retryDelay, shouldRetryResponse } from "../esm/runtime/internal/retry-policy.js";

test("retryDelay honors retry-after zero for deterministic tests", () => {
  const response = new Response("{}", { status: 500, headers: { "retry-after": "0" } });
  assert.equal(retryDelay(response, 3), 0);
});

test("retryDelay parses retry-after dates", () => {
  const date = new Date(Date.now() + 10_000).toUTCString();
  const response = new Response("{}", { status: 429, headers: { "retry-after": date } });
  const delay = retryDelay(response, 0);
  assert.ok(delay >= 0);
  assert.ok(delay <= 60_000);
});

test("retryDelay applies capped full jitter to the exponential (no Retry-After) branch", () => {
  const realRandom = Math.random;
  try {
    Math.random = () => 0;
    assert.equal(retryDelay(undefined, 0), 125);
    assert.equal(retryDelay(undefined, 40), 30_000);
    Math.random = () => 1;
    assert.ok(retryDelay(undefined, 0) <= 250);
    assert.ok(retryDelay(undefined, 40) <= 60_000);
  } finally {
    Math.random = realRandom;
  }
});

test("shouldRetryResponse retries GET 500 inside retry budget", () => {
  const response = new Response("{}", { status: 500 });
  assert.equal(shouldRetryResponse({ method: "GET", path: "/v1/x" }, {}, response, 0, 1), true);
});

test("shouldRetryResponse does not retry unsafe mutation without idempotency key", () => {
  const response = new Response("{}", { status: 500 });
  assert.equal(shouldRetryResponse({ method: "POST", path: "/v1/x" }, {}, response, 0, 1), false);
});

test("canRetry allows GET only, regardless of an idempotency key", () => {
  assert.equal(canRetry({ method: "GET", path: "/v1/x" }, {}), true);
  assert.equal(canRetry({ method: "POST", path: "/v1/x" }, {}), false);
  assert.equal(canRetry({ method: "POST", path: "/v1/x" }, { idempotencyKey: "idem" }), false);
  assert.equal(canRetry({ method: "PUT", path: "/v1/x" }, { idempotencyKey: "idem" }), false);
  assert.equal(canRetry({ method: "PATCH", path: "/v1/x" }, { idempotencyKey: "idem" }), false);
  assert.equal(canRetry({ method: "DELETE", path: "/v1/x" }, { idempotencyKey: "idem" }), false);
});

test("only the six documented transient HTTP statuses can retry a GET", () => {
  for (const status of [400, 408, 429, 500, 501, 502, 503, 504, 505, 599]) {
    const response = new Response(null, { status });
    assert.equal(shouldRetryResponse({ method: "GET", path: "/" }, {}, response, 0, 1),
      [408, 429, 500, 502, 503, 504].includes(status));
  }
});

test("Retry-After accepts delay seconds and HTTP dates, bounds waits, and rejects malformed values", () => {
  for (const bad of ["", "-1", "1.5", "0x10", "+1", "1e2", "1000000000000000000000000000",
    "2026-01-01", "8/10/2026", "Fri, 31 Feb 2026 12:01:25 GMT", "tomorrow"]) {
    assert.equal(parseRetryAfter(bad), undefined, bad);
    assert.ok(retryDelay(new Response(null, { headers: { "retry-after": bad } }), 0) >= 125);
  }
  assert.equal(parseRetryAfter("0"), 0);
  assert.equal(parseRetryAfter("3"), 3000);
  assert.equal(parseRetryAfter("61"), 60000);
  assert.equal(parseRetryAfter(new Date(Date.now() + 120000).toUTCString()), 60000);
});
