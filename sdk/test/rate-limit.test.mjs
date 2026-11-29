import assert from "node:assert/strict";
import { test } from "node:test";
import { PlakyClient, RateLimitSink } from "../esm/index.js";

test("RateLimitSink captures X-RateLimit-* headers after request", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: [], hasMore: false }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-ratelimit-limit": "200",
        "x-ratelimit-remaining": "199",
        "x-ratelimit-reset": "1716624000",
      },
    });
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  await client.spaces.list();
  assert.equal(client.rateLimit.last.limit, 200);
  assert.equal(client.rateLimit.last.remaining, 199);
  assert.equal(client.rateLimit.last.resetAt, 1716624000 * 1000);
});

test("RateLimitSink leaves unknown headers as undefined", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: [], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  await client.spaces.list();
  assert.equal(client.rateLimit.last.limit, undefined);
  assert.equal(client.rateLimit.last.remaining, undefined);
});

test("estimatedRemaining falls back to client-side rolling window", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: [], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  assert.equal(client.rateLimit.estimatedRemaining(), 200);
  await client.spaces.list();
  await client.spaces.list();
  await client.spaces.list();
  assert.equal(client.rateLimit.estimatedRemaining(), 197);
  assert.equal(client.rateLimit.wouldThrottle(), false);
});

test("rolling window prunes entries past 60 seconds", () => {
  const sink = new RateLimitSink({ windowMs: 1000, maxPerWindow: 5 });
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) sink.record(t0 + i);
  assert.equal(sink.estimatedRemaining(t0 + 10), 0);
  assert.equal(sink.wouldThrottle(t0 + 10), true);
  assert.equal(sink.estimatedRemaining(t0 + 500), 0);
  assert.equal(sink.estimatedRemaining(t0 + 1500), 5);
});

test("msUntilNextSlot computes wait until oldest entry expires", () => {
  const sink = new RateLimitSink({ windowMs: 1000, maxPerWindow: 2 });
  sink.record(1000);
  sink.record(1500);
  assert.equal(sink.msUntilNextSlot(1500), 500);
  assert.equal(sink.msUntilNextSlot(2200), 0);
});

test("when server reports remaining, that takes precedence over rolling window", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: [], hasMore: false }), {
      status: 200,
      headers: { "content-type": "application/json", "x-ratelimit-remaining": "42" },
    });
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  await client.spaces.list();
  assert.equal(client.rateLimit.estimatedRemaining(), 42);
});

test("RateLimitSink.reset clears both views", () => {
  const sink = new RateLimitSink();
  sink.record(1000);
  sink.record(2000);
  sink.reset();
  assert.equal(sink.estimatedRemaining(3000), 200);
  assert.deepEqual(sink.last, {});
});

test("server throttling expires at reset or the local window and agrees with the wait estimate", (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  for (const reset of [true, false]) {
    const sink = new RateLimitSink({ maxPerWindow: 3, windowMs: 1000 });
    const until = now + (reset ? 2000 : 1000);
    const headers = new Headers({ "x-ratelimit-remaining": "0" });
    if (reset) headers.set("x-ratelimit-reset", String(until / 1000));
    sink.observe(headers);
    assert.equal(sink.wouldThrottle(until - 1), true);
    assert.equal(sink.msUntilNextSlot(until - 1), 1);
    assert.equal(sink.estimatedRemaining(until), 3);
    assert.equal(sink.wouldThrottle(until), false);
    assert.equal(sink.msUntilNextSlot(until), 0);
  }
  const sink = new RateLimitSink({ maxPerWindow: 1, windowMs: 1000 });
  sink.observe(new Headers({ "x-ratelimit-remaining": "1" }));
  assert.equal(sink.wouldThrottle(now), false);
  assert.equal(sink.msUntilNextSlot(now), 0);
  sink.record(now + 10);
  assert.equal(sink.msUntilNextSlot(now + 1000), 10);
});

test("a short server reset still waits for a saturated rolling window to release a slot", () => {
  const sink = new RateLimitSink({ maxPerWindow: 1, windowMs: 5000 });
  const now = 1_800_000_000_000;
  sink.observe(new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1" }), now);
  assert.equal(sink.msUntilNextSlot(now), 5000);
  assert.equal(sink.msUntilNextSlot(now + 1000), 4000);
  assert.equal(sink.wouldThrottle(now + 5000), false);
});
