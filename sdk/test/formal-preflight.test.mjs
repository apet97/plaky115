// Coupled traces for the MutationReceipts model: a body the SDK cannot send as its caller wrote it is refused in
// FailedBeforeSend, ahead of the request interceptor, the dispatch callback and fetch (NoAttemptBeforeSend), and a
// batch that holds one keeps its completed prefix (CompletedPrefixPreserved).
// scripts/verify-formal.mjs binds these exact titles.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bulkUpdateItems, PlakyClient, PlakyPartialMutationError } from "../esm/index.js";
import { request } from "../esm/runtime/http.js";

const apiKey = "formal-preflight-plaky-fixture-key";
const ids = { spaceId: 1, boardId: 2, itemId: 3 };
const lone = "a\ud800b";
const sparse = [1];
sparse[2] = 3;

// A client that counts what a write reaches: the request interceptor, the dispatch callback and fetch.
function observed() {
  const seen = { intercepted: 0, dispatched: 0, sent: [] };
  const client = new PlakyClient({
    apiKey, maxRetries: 0,
    interceptors: { request: ({ url, init }) => { if (init.method !== "GET") seen.intercepted++; return { url, init }; } },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (init.method === "GET") return Response.json({ id: Number(path.split("/").at(-1)), title: "Entity" });
      seen.sent.push(`${init.method} ${path} ${init.body}`);
      return init.method === "PUT" ? new Response(null, { status: 200 }) : Response.json({ id: 3 }, { status: init.method === "POST" ? 201 : 200 });
    },
  });
  return { client, seen, options: { onBeforeDispatch() { seen.dispatched++; } } };
}

// Values JSON would send as null, or that another encoder would send as different text.
const unsendable = [
  ["NaN", { n: NaN }],
  ["Infinity", { n: Infinity }],
  ["negative Infinity", { n: -Infinity }],
  ["a boxed NaN", { n: new Number(NaN) }],
  ["NaN nested in an array", { n: { nested: [NaN] } }],
  ["an invalid Date", { d: new Date(NaN) }],
  ["an array hole", { a: sparse }],
  ["undefined in an array", { a: [undefined] }],
  ["a function in an array", { a: [() => 1] }],
  ["a symbol in an array", { a: [Symbol("s")] }],
  ["an unpaired surrogate in a value", { t: lone }],
  ["an unpaired surrogate in a property name", { [lone]: 1 }],
];

const fields = body => (client, options) => client.items.updateFields({ ...ids, body }, options);
const field = body => (client, options) => client.items.updateField({ ...ids, itemFieldKey: "status", body }, options);
const subscriptions = (body, dryRun) => (client, options) => client.items.overrideSubscriptions({ ...ids, body, ...(dryRun ? { dryRun } : {}) }, options);

test("a body the SDK cannot send as written is refused before the interceptor, the dispatch callback and fetch", { timeout: 30_000 }, async () => {
  const refused = [
    ...unsendable.map(([label, body]) => ["updateFields with " + label, fields(body), TypeError]),
    ...unsendable.slice(0, 1).map(([label, body]) => ["create with " + label, (client, options) => client.items.create({ spaceId: 1, boardId: 2, body: { title: "t", fields: body } }, options), TypeError]),
    ["updateField without a value", field({}), TypeError],
    ["updateField with an undefined value", field({ value: undefined }), TypeError],
    ["updateField with an inherited value", field(Object.create({ value: 1 })), TypeError],
    ["updateField with NaN", field({ value: NaN }), TypeError],
    ["updateField with an unpaired surrogate", field({ value: lone }), TypeError],
    ["updateField whose field key has an unpaired surrogate", (client, options) => client.items.updateField({ ...ids, itemFieldKey: lone, body: { value: 1 } }, options), Error],
    ...[false, true].flatMap(dryRun => [
      [`overrideSubscriptions without either array, dryRun ${dryRun}`, subscriptions({}, dryRun), TypeError],
      [`overrideSubscriptions without teamIds, dryRun ${dryRun}`, subscriptions({ userIds: [] }, dryRun), TypeError],
      [`overrideSubscriptions without userIds, dryRun ${dryRun}`, subscriptions({ teamIds: [] }, dryRun), TypeError],
      [`overrideSubscriptions with an undefined array, dryRun ${dryRun}`, subscriptions({ userIds: [], teamIds: undefined }, dryRun), TypeError],
    ]),
  ];
  for (const [label, write, family] of refused) {
    const { client, seen, options } = observed();
    // A refusal may be thrown or returned as a rejection: either way nothing was started.
    const error = await (async () => write(client, options))().then(() => assert.fail(label + ": expected a refusal"), caught => caught);
    assert.ok(error instanceof family, `${label}: ${error}`);
    assert.equal(String(error.message).includes("\ud800"), false, label);
    assert.deepEqual(seen, { intercepted: 0, dispatched: 0, sent: [] }, label);
  }

  // The values beside them that JSON carries are sent as written, through the same interceptor and callback.
  const item = "/v1/public/spaces/1/boards/2/items/3";
  for (const [label, write, wire] of [
    ["updateFields", fields({ n: 1e308, d: new Date(0), a: [null], t: "a\u{1f600}b", dropped: undefined }),
      `PATCH ${item}/fields {"n":1e+308,"d":"1970-01-01T00:00:00.000Z","a":[null],"t":"a\u{1f600}b"}`],
    ["updateField clearing the field", field({ value: null }), `PATCH ${item}/fields/status {"value":null}`],
    ["overrideSubscriptions removing everyone", subscriptions({ userIds: [], teamIds: [] }, false), `PUT ${item}/subscriptions {"userIds":[],"teamIds":[]}`],
  ]) {
    const { client, seen, options } = observed();
    await write(client, options);
    assert.deepEqual(seen, { intercepted: 1, dispatched: 1, sent: [wire] }, label);
  }
});

const receiptFacts = receipts => receipts.map(receipt =>
  [receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds.itemId]);

test("a batch holding a body that cannot be sent keeps its completed prefix and never attempts that index", { timeout: 30_000 }, async () => {
  const completed = id => ["completed", "completed", true, false, id];
  const planned = id => ["planned", "preflight", false, false, id];
  const refused = ["failed", "preflight", false, false, "4"];
  const patch = id => `PATCH /v1/public/spaces/1/boards/2/items/${id}/fields {"n":${id}}`;
  for (const [label, body] of unsendable) {
    const updates = () => [{ itemId: 3, body: { n: 3 } }, { itemId: 4, body }, { itemId: 5, body: { n: 5 } }];

    // Stopping at the first failure: the earlier write stays completed and the later one is never started.
    let { client, seen } = observed();
    const partial = await bulkUpdateItems(client, { space: 1, board: 2, updates: updates(), throwOnError: true })
      .then(() => assert.fail(label + ": expected a stopped batch"), caught => caught);
    assert.ok(partial instanceof PlakyPartialMutationError, `${label}: ${partial}`);
    assert.deepEqual(receiptFacts(partial.receipts), [completed("3"), refused, planned("5")], label);
    assert.deepEqual(seen.sent, [patch(3)], label);

    // Continuing past it: the refused index is still never sent.
    ({ client, seen } = observed());
    const receipts = await bulkUpdateItems(client, { space: 1, board: 2, updates: updates() });
    assert.deepEqual(receiptFacts(receipts), [completed("3"), refused, completed("5")], label);
    assert.equal(receipts[1].error.name, "TypeError", label);
    assert.deepEqual(seen.sent, [patch(3), patch(5)], label);

    // A preview reports the same refusal and sends no write.
    ({ client, seen } = observed());
    const preview = await bulkUpdateItems(client, { space: 1, board: 2, updates: updates(), dryRun: true });
    assert.deepEqual(receiptFacts(preview), [planned("3"), refused, planned("5")], label);
    assert.deepEqual(seen.sent, [], label);
  }
});

// The transport's own checks, reached directly. URL, URLSearchParams and fetch would each replace an unpaired
// surrogate with U+FFFD without saying so, and the write would go to another target or carry other text.
test("a write whose path, query, text body or property name holds an unpaired surrogate is refused before the interceptor, the dispatch callback and fetch", { timeout: 30_000 }, async () => {
  const seen = { intercepted: 0, dispatched: 0, sent: [] };
  const options = {
    apiKey, serverURL: "https://example.test", maxRetries: 0,
    interceptors: { request: ({ url, init }) => { seen.intercepted++; return { url, init }; } },
    onBeforeDispatch() { seen.dispatched++; },
    fetch: async (url, init) => {
      seen.sent.push(`${init.method} ${new URL(url).pathname}${new URL(url).search} ${init.body}`);
      return Response.json({ id: 3 }, { status: 201 });
    },
  };
  const path = "/v1/public/spaces/1/boards/2/items";
  for (const [label, raw] of [
    ["the path", { path: `${path}/3/fields/${lone}` }],
    ["a query name", { path, query: { [lone]: "1" } }],
    ["a query value", { path, query: { note: lone } }],
    ["a query array element", { path, query: { note: ["fine", lone] } }],
    ["a text body", { path, body: lone }],
    ["a property name beside ID fields", { path, operationId: "createItem", body: { title: "t", groupId: 4, [lone]: 1 } }],
  ]) {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const error = await (async () => request({ method, ...raw }, options))().then(() => assert.fail(label + ": expected a refusal"), caught => caught);
      assert.ok(error instanceof TypeError, `${method} with an unpaired surrogate in ${label}: ${error}`);
      assert.equal(String(error.message).includes("\ud800"), false, label);
      assert.deepEqual(seen, { intercepted: 0, dispatched: 0, sent: [] }, method + " " + label);
    }
  }

  // The same places holding a surrogate pair are sent once, as written.
  const pair = "a\u{1f600}b";
  const encoded = encodeURIComponent(pair);
  await request({ method: "POST", path: `${path}/${encoded}`, query: { [pair]: pair, note: ["fine", pair] }, body: pair }, options);
  await request({ method: "POST", path, operationId: "createItem", body: { title: "t", groupId: 4, [pair]: 1 } }, options);
  assert.deepEqual(seen, { intercepted: 2, dispatched: 2, sent: [
    `POST ${path}/${encoded}?${encoded}=${encoded}&note=fine&note=${encoded} ${pair}`,
    `POST ${path} {"title":"t","groupId":4,"${pair}":1}`,
  ] });
});
