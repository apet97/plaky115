import assert from "node:assert/strict";
import { test } from "node:test";
import { PlakyAbortError, PlakyClient, bulkUpdateItems, withRetries } from "../esm/index.js";

const target = { spaceId: 1, boardId: 2, itemId: 3 };

function paced(requestsPerMinute, respond = () => Response.json({ id: 3 }), options = {}) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push(performance.now());
    return respond(sent.length, url, init);
  };
  return { sent, client: new PlakyClient({ apiKey: "pacing-fixture-key", fetch, requestsPerMinute, ...options }) };
}

function recorded(requestsPerMinute, respond = () => Response.json({ id: 3, data: [], hasMore: false })) {
  const wire = [];
  const { client } = paced(requestsPerMinute, (n, url, { method, body }) => {
    const { pathname, search } = new URL(url);
    wire.push(`${method} ${pathname}${search} ${body ?? ""}`);
    return respond(n);
  });
  return { wire, client };
}

const pause = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

function assertTurns(sent, started, interval) {
  const late = sent.map((time, turn) => time - started - turn * interval);
  assert.ok(late.every((milliseconds) => milliseconds >= -2), `${late}`);
}

test("requestsPerMinute spaces concurrent requests, and without it none waits", async () => {
  const { sent, client } = paced(1500);
  const started = performance.now();
  await Promise.all(Array.from({ length: 5 }, () => client.items.get(target)));
  assert.equal(sent.length, 5);
  assertTurns(sent, started, 40);
  assert.equal(paced(undefined).client.requestOptions().pace, undefined);
});

test("the first request does not wait", { timeout: 30_000 }, async () => {
  const { sent, client } = paced(1);
  await client.items.get(target);
  assert.equal(sent.length, 1);
});

test("a retry of a GET is paced, and a write is still sent once", async () => {
  const read = paced(1500, (n) => n === 1 ? new Response("{}", { status: 503, headers: { "retry-after": "0" } }) : Response.json({ id: 3 }));
  const started = performance.now();
  await read.client.items.get(target);
  assert.equal(read.sent.length, 2);
  assertTurns(read.sent, started, 40);
  const write = paced(1500, () => new Response("{}", { status: 503, headers: { "retry-after": "0" } }));
  await assert.rejects(write.client.items.updateFields({ ...target, body: { a: 1 } }), { status: 503 });
  assert.equal(write.sent.length, 1);
});

test("the wait is not counted against the request timeout", async () => {
  const { sent, client } = paced(600, undefined, { timeoutMs: 60 });
  const started = performance.now();
  await Promise.all(Array.from({ length: 3 }, () => client.items.get(target)));
  assert.equal(sent.length, 3);
  assertTurns(sent, started, 100);
});

test("an abort while a write waits sends nothing and leaves it unattempted", { timeout: 30_000 }, async () => {
  const { sent, client } = paced(1);
  await client.items.get(target);
  const controller = new AbortController();
  let dispatched = 0;
  const write = client.items.updateFields({ ...target, body: { a: 1 } }, { signal: controller.signal, onBeforeDispatch: () => { dispatched++; } });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(write, PlakyAbortError);
  const gone = AbortSignal.abort();
  await assert.rejects(client.items.updateFields({ ...target, body: { a: 1 } }, { signal: gone }), PlakyAbortError);
  assert.deepEqual([sent.length, dispatched], [1, 0]);
});

test("an abort between two paced updates keeps the first receipt and leaves the rest unattempted", async () => {
  const controller = new AbortController();
  const writes = [];
  const { client } = paced(600, (_n, url, init) => {
    if (init.method === "GET") return Response.json({ id: new URL(url).pathname.endsWith("/boards/2") ? 2 : 1, title: "T" });
    writes.push(new URL(url).pathname);
    setTimeout(() => controller.abort(), 5);
    return Response.json({ id: 3 });
  });
  const updates = [3, 4, 5].map((itemId) => ({ itemId, body: { a: 1 } }));
  const error = await bulkUpdateItems(client, { space: 1, board: 2, updates, signal: controller.signal }).catch((reason) => reason);
  assert.deepEqual(writes, ["/v1/public/spaces/1/boards/2/items/3/fields"]);
  assert.deepEqual((error.receipts ?? error).map(({ status, attempted, mayHaveCommitted, targetIds }) => [targetIds.itemId, status, attempted, mayHaveCommitted]),
    [["3", "completed", true, false], ["4", "failed", false, false], ["5", "planned", false, false]]);
});

test("a client made by withOptions shares the pace unless it is given its own", { timeout: 30_000 }, async () => {
  const { sent, client } = paced(1500);
  const started = performance.now();
  await client.items.get(target);
  await client.withOptions({ timeoutMs: 1000 }).items.get(target);
  await client.withOptions({ maxRetries: 0 }).withOptions({ timeoutMs: 1000 }).items.get(target);
  assert.equal(sent.length, 3);
  assertTurns(sent, started, 40);
  assert.equal(client.withOptions({ timeoutMs: 1000 }).options.requestsPerMinute, 1500);
  const slow = paced(1);
  await slow.client.items.get(target);
  const own = slow.client.withOptions({ requestsPerMinute: 60_000 });
  await Promise.all([own.items.get(target), own.items.get(target)]);
  assert.equal(slow.sent.length, 3);
});

test("requestsPerMinute must be a positive number of at most 60000", () => {
  for (const requestsPerMinute of [0, -1, NaN, Infinity, 60_001, "60", null, 1n]) {
    assert.throws(() => new PlakyClient({ apiKey: "pacing-fixture-key", requestsPerMinute }), /requestsPerMinute/);
  }
});

for (const rate of [undefined, 1500]) {
  test(`a request is sent as it was when the call was made, ${rate ? "however long it waits" : "and without a rate it does not wait"}`, async () => {
    const { wire, client } = recorded(rate);
    const raw = { method: "POST", path: "", query: { tag: [0] }, body: { rows: [0] } };
    const calls = [1, 2, 3].map((id) => {
      raw.path = `/v1/rows/${id}`;
      raw.query.tag[0] = id;
      raw.body.rows[0] = id;
      return id === 2 ? client.requestWithResponse(raw) : client.request(raw);
    });
    Object.assign(raw, { method: "DELETE", path: "/v1/other", query: {}, body: "late", expectedStatuses: [418], requireCreatedId: true, responseType: "blob" });
    const emails = ["a@example.com"];
    const expand = ["fields"];
    const item = { ...target, expand };
    const update = { ...target, body: { a: [1] } };
    calls.push(client.users.list({ emails }), client.items.get(item), client.items.updateFields(update));
    emails[0] = "b@example.com";
    expand.length = 0;
    item.itemId = 4;
    update.itemId = 4;
    update.body.a[0] = 2;
    const results = await Promise.all(calls);
    assert.deepEqual([results[0].id, results[1].data.id], [3, 3]);
    const path = "/v1/public/spaces/1/boards/2/items/3";
    assert.deepEqual(wire, [
      ...[1, 2, 3].map((id) => `POST /v1/rows/${id}?tag=${id} {"rows":[${id}]}`),
      "GET /v1/public/users?emails=a%40example.com ", `GET ${path}?expand=fields `, `PATCH ${path}/fields {"a":[1]}`,
    ]);
  });
}

test("a retry repeats the request of the first attempt", async () => {
  const raw = { method: "GET", path: "/v1/a", query: { tag: ["a"] } };
  const { wire, client } = recorded(undefined, (n) => {
    raw.path = "/v1/b";
    raw.query.tag[0] = "b";
    return n === 1 ? new Response("{}", { status: 503, headers: { "retry-after": "0" } }) : Response.json({});
  });
  await client.request(raw);
  assert.deepEqual(wire, ["GET /v1/a?tag=a ", "GET /v1/a?tag=a "]);
});

test("a request that is refused or already aborted takes no turn", { timeout: 30_000 }, async () => {
  const { sent, client } = paced(1);
  await assert.rejects(client.request({ method: "POST", path: "/v1/\ud800" }), TypeError);
  await assert.rejects(client.request({ method: "POST", path: "/v1/a", body: { n: NaN } }), TypeError);
  await assert.rejects(client.items.get(target, { signal: AbortSignal.abort() }), PlakyAbortError);
  await client.items.get(target);
  assert.equal(sent.length, 1);
});

test("a write that is refused, or aborted while it waits, is not called again by withRetries", { timeout: 30_000 }, async () => {
  const { sent, client } = paced(1);
  await client.items.get(target);
  for (const raw of [{ path: "/v1/\ud800" }, { path: "/v1/a", body: { n: NaN } }, { path: "/v1/a" }]) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20);
    let calls = 0;
    await assert.rejects(withRetries(() => {
      calls++;
      return client.request({ method: "POST", ...raw }, { signal: controller.signal });
    }, { kind: "read", maxRetries: 2, baseDelayMs: 0, isRetryable: () => true }));
    clearTimeout(timer);
    assert.equal(calls, 1);
  }
  assert.equal(sent.length, 1);
});

test("a wait that is longer than a timer can hold is still a wait", { timeout: 30_000 }, async () => {
  const { sent, client } = paced(0.00001);
  await client.items.get(target);
  const controller = new AbortController();
  const late = client.items.get(target, { signal: controller.signal });
  await Promise.race([late, pause(100)]);
  controller.abort();
  await assert.rejects(late, PlakyAbortError);
  assert.equal(sent.length, 1);
});

test("a wait that is longer than a timer can hold is waited in pieces", async (t) => {
  let clock = 1000;
  t.mock.method(performance, "now", () => clock);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timers = t.mock.method(globalThis, "setTimeout").mock;
  const { wire, client } = recorded(0.00001);
  const passes = async (milliseconds) => {
    clock += milliseconds;
    t.mock.timers.tick(milliseconds);
    await new Promise((resolve) => { setImmediate(resolve); });
    return wire.length;
  };
  await client.items.get(target);
  const late = client.items.get(target);
  const longest = 2 ** 31 - 1;
  assert.deepEqual([await passes(longest), await passes(longest), await passes(6_000_000_000 - 2 * longest - 1)], [1, 1, 1]);
  assert.equal(await passes(1), 2);
  await late;
  assert.equal(Math.max(...timers.calls.map((call) => call.arguments[1])), longest);
});

test("turns that no request took are not saved up", async () => {
  const { sent, client } = paced(1500);
  await client.items.get(target);
  await pause(200);
  const started = performance.now();
  await Promise.all(Array.from({ length: 4 }, () => client.items.get(target)));
  assertTurns(sent.slice(1), started, 40);
});
