import assert from "node:assert/strict";
import { test } from "node:test";
import { PlakyAbortError, PlakyClient, bulkUpdateItems } from "../esm/index.js";

const target = { spaceId: 1, boardId: 2, itemId: 3 };

function paced(requestsPerMinute, respond = () => Response.json({ id: 3 }), options = {}) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push(performance.now());
    return respond(sent.length, url, init);
  };
  return { sent, client: new PlakyClient({ apiKey: "pacing-fixture-key", fetch, requestsPerMinute, ...options }) };
}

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
