import assert from "node:assert/strict";
import { test } from "node:test";
import { PlakyClient, withRetries, PlakyRateLimitError, PlakyServerError } from "../esm/index.js";

test("withRetries rejects invalid retry settings", async () => {
  for (const opts of [
    { maxRetries: Number.POSITIVE_INFINITY },
    { maxRetries: -1 },
    { maxRetries: 1.5 },
    { maxRetries: 1, baseDelayMs: Number.NaN },
  ]) {
    await assert.rejects(withRetries(async () => "unused", { kind: "read", ...opts }));
  }
});

test("withRetries rejects non-read retry intent before invoking the operation", async () => {
  let calls = 0;
  await assert.rejects(
    withRetries(async () => {
      calls++;
      return "unused";
    }, { kind: "write", maxRetries: 1 }),
    /kind=read/,
  );
  assert.equal(calls, 0);
});

function rateLimitError(retryAfterMs) {
  return new PlakyRateLimitError("rate", {
    status: 429,
    method: "GET",
    url: "https://x",
    headers: new Headers(),
    retryAfterMs,
  });
}

async function withCapturedDelays(fn) {
  const realSetTimeout = globalThis.setTimeout;
  const delays = [];
  globalThis.setTimeout = (cb, ms) => {
    delays.push(ms);
    return realSetTimeout(cb, 0);
  };
  try {
    const result = await fn();
    return { result, delays };
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
}

test("withRetries retries a retryable error then resolves", async () => {
  let calls = 0;
  const { result } = await withCapturedDelays(() =>
    withRetries(async () => {
      calls++;
      if (calls === 1) {
        throw new PlakyServerError("boom", { status: 500, method: "GET", url: "https://x", headers: new Headers() });
      }
      return "ok";
    }, { kind: "read", maxRetries: 2 }),
  );
  assert.equal(result, "ok");
  assert.equal(calls, 2);
});

test("withRetries clamps a hostile retry-after to <= 60s", async () => {
  let calls = 0;
  const { result, delays } = await withCapturedDelays(() =>
    withRetries(async () => {
      calls++;
      if (calls === 1) throw rateLimitError(999_999_999_000);
      return "ok";
    }, { kind: "read", maxRetries: 1 }),
  );
  assert.equal(result, "ok");
  assert.ok(delays.length >= 1);
  assert.ok(delays[0] <= 60_000 + 100, `delay ${delays[0]} should be clamped to <= 60s (+jitter)`);
});

test("withRetries ignores a non-positive retry-after and uses computed backoff", async () => {
  let calls = 0;
  const { delays } = await withCapturedDelays(() =>
    withRetries(async () => {
      calls++;
      if (calls === 1) throw rateLimitError(-5000);
      return "ok";
    }, { kind: "read", maxRetries: 1, baseDelayMs: 250 }),
  );
  assert.ok(delays[0] >= 250, `delay ${delays[0]} should fall back to computed backoff, not fire immediately`);
  assert.ok(delays[0] <= 350);
});

test("withRetries rethrows a non-retryable error without waiting", async () => {
  await assert.rejects(
    withRetries(async () => {
      throw new Error("not retryable");
    }, { kind: "read", maxRetries: 3 }),
    (err) => err.message === "not retryable",
  );
});

test("withRetries never replays a create even with read intent and a permissive predicate", async () => {
  for (const failure of ["status", "connection"]) {
    const methods = [];
    const c = new PlakyClient({ apiKey: "fixture", fetch: async (_url, init) => {
      methods.push(init.method);
      if (methods.length > 1) return Response.json({ id: 2 }, { status: 201 });
      if (failure === "connection") throw new TypeError("connection lost");
      return Response.json({}, { status: 503 });
    } });
    await assert.rejects(withRetries(() => c.items.create({ spaceId: 1, boardId: 2, body: {} }),
      { kind: "read", maxRetries: 1, isRetryable: () => true }));
    assert.deepEqual(methods, ["POST"]);
  }
});

test("a callback with an unknown method requires explicit read intent to retry", async () => {
  for (const kind of [undefined, "read"]) {
    let calls = 0;
    const result = withRetries(async () => {
      if (++calls === 1) throw new Error("unknown method");
      return calls;
    }, { ...(kind && { kind }), maxRetries: 1, baseDelayMs: 0, isRetryable: () => true });
    if (kind) assert.equal(await result, 2);
    else { await assert.rejects(result, /unknown method/); assert.equal(calls, 1); }
  }
});

test("concurrent requests throwing one interceptor error retain their own retry decisions", async () => {
  const error = new Error("shared response interceptor");
  const c = new PlakyClient({ apiKey: "fixture", maxRetries: 0, fetch: async () => Response.json({}, { status: 503 }),
    interceptors: { response() { throw error; } } });
  const [write, read] = await Promise.all([
    c.items.create({ spaceId: 1, boardId: 2, body: {} }).catch(err => err),
    c.users.me().catch(err => err),
  ]);
  let writes = 0;
  let reads = 0;
  const options = { kind: "read", maxRetries: 1, baseDelayMs: 0, isRetryable: () => true };
  await assert.rejects(withRetries(async () => { writes++; throw write; }, options));
  await assert.rejects(withRetries(async () => { reads++; throw read; }, options));
  assert.equal(writes, 1);
  assert.equal(reads, 2);
});
