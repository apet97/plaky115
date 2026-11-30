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
function observed(extra = {}) {
  const seen = { intercepted: 0, dispatched: 0, sent: [] };
  const client = new PlakyClient({
    apiKey, maxRetries: 0, ...extra,
    interceptors: { request: ({ url, init }) => { if (init.method !== "GET") seen.intercepted++; return { url, init }; } },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (init.method === "GET") return Response.json({ id: Number(path.split("/").at(-1)), title: "Entity" });
      seen.sent.push(`${init.method} ${path} ${init.body}`);
      return init.method === "PUT" && !path.endsWith("/reactions") ? new Response(null, { status: 200 }) : Response.json({ id: 3 }, { status: init.method === "POST" && !path.endsWith("/comments") ? 201 : 200 });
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
  // Binary data has no JSON form: JSON.stringify would send an object of indexes, or an empty object.
  ["a typed array", { b: new Uint8Array([1, 2]) }],
  ["a Buffer", { b: Buffer.from("x") }],
  ["an ArrayBuffer", { b: new ArrayBuffer(2) }],
  ["a DataView nested in an array", { b: [new DataView(new ArrayBuffer(2))] }],
  ["a Blob", { b: new Blob(["x"]) }],
  // Objects whose own state JSON cannot see: JSON.stringify would send an empty object.
  ["a Map", { m: new Map([["a", 1]]) }],
  ["a Set nested in an array", { m: [new Set([1])] }],
  ["an Error", { m: new Error("lost") }],
  // Text that JSON.stringify writes into the body as it is.
  ["a raw JSON number outside the range of a double", { n: JSON.rawJSON("1e400") }],
  ["a raw JSON number in a property named with an unpaired surrogate", { ["a\ud800b"]: JSON.rawJSON("1.50") }],
  ["a raw JSON string with an unpaired surrogate", { t: [JSON.rawJSON('"a\\ud800b"')] }],
  ["an instance with private state", { m: new (class { #state = 1; get state() { return this.#state; } })() }],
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
    ["updateField whose field key has an unpaired surrogate", (client, options) => client.items.updateField({ ...ids, itemFieldKey: lone, body: { value: 1 } }, options), TypeError],
    ["updateFields with a typed array as the whole body", fields(new Uint8Array([1, 2])), TypeError],
    ["updateFields with a Buffer as the whole body", fields(Buffer.from("{}")), TypeError],
    // JSON.rawJSON makes an object, but what it writes is a number: no JSON object a write could send.
    ...["1", "1.0", "9007199254740993", '"text"', "null"].flatMap(text => [false, true].flatMap(dryRun => [
      ["create", body => (client, options) => client.items.create({ spaceId: 1, boardId: 2, body, ...(dryRun ? { dryRun } : {}) }, options)],
      ["updateFields", body => (client, options) => client.items.updateFields({ ...ids, body, ...(dryRun ? { dryRun } : {}) }, options)],
      ["reactions.replace", body => (client, options) => client.reactions.replace({ ...ids, itemCommentId: 4, body, ...(dryRun ? { dryRun } : {}) }, options)],
      ["updateField", body => (client, options) => client.items.updateField({ ...ids, itemFieldKey: "status", body, ...(dryRun ? { dryRun } : {}) }, options)],
    ].flatMap(([name, write]) => [
      [`${name} with the raw JSON text ${text} as the whole body, dryRun ${dryRun}`, write(JSON.rawJSON(text)), TypeError],
      [`${name} with a body whose toJSON gives the raw JSON text ${text}, dryRun ${dryRun}`, write({ toJSON: () => JSON.rawJSON(text) }), TypeError],
    ]))),
    ["updateField with a typed array", field({ value: new Uint8Array([1, 2]) }), TypeError],
    ...[false, true].flatMap(dryRun => [
      [`overrideSubscriptions without either array, dryRun ${dryRun}`, subscriptions({}, dryRun), TypeError],
      [`overrideSubscriptions without teamIds, dryRun ${dryRun}`, subscriptions({ userIds: [] }, dryRun), TypeError],
      [`overrideSubscriptions without userIds, dryRun ${dryRun}`, subscriptions({ teamIds: [] }, dryRun), TypeError],
      [`overrideSubscriptions with an undefined array, dryRun ${dryRun}`, subscriptions({ userIds: [], teamIds: undefined }, dryRun), TypeError],
    ]),
  ];
  for (const [label, write, family] of refused) {
    const { client, seen, options } = observed();
    // The refusal arrives as a rejection, so a caller that attaches a handler to the returned promise sees it.
    let pending;
    assert.doesNotThrow(() => { pending = write(client, options); }, label);
    const error = await pending.then(() => assert.fail(label + ": expected a refusal"), caught => caught);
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

// The body is judged and sent from one copy taken when the call is made (jsonBody, fieldValueBody). A change the
// caller makes afterwards is neither sent nor able to turn a judged body into one that cannot be sent as written.
test("a write sends the body as it was when the call was made, read once", { timeout: 30_000 }, async () => {
  const item = "/v1/public/spaces/1/boards/2/items/3";
  const rows = [
    ["updateFields", body => fields(body), () => ({ n: 1, nested: { list: [1, 2] } }),
      body => { body.n = NaN; body.nested.list.push(Infinity); body.late = lone; },
      `PATCH ${item}/fields {"n":1,"nested":{"list":[1,2]}}`],
    ["updateField", body => field(body), () => ({ value: { n: 1, list: [1, 2] } }),
      body => { body.value.n = NaN; body.value.list.push(Infinity); delete body.value; },
      `PATCH ${item}/fields/status {"value":{"n":1,"list":[1,2]}}`],
    ["create", body => (client, options) => client.items.create({ spaceId: 1, boardId: 2, body }, options), () => ({ title: "t", fields: { n: 1 } }),
      body => { body.title = lone; body.fields.n = NaN; },
      'POST /v1/public/spaces/1/boards/2/items {"title":"t","fields":{"n":1}}'],
    ["overrideSubscriptions", body => subscriptions(body, false), () => ({ userIds: [1], teamIds: [2] }),
      body => { body.userIds.push(9); delete body.teamIds; },
      `PUT ${item}/subscriptions {"userIds":[1],"teamIds":[2]}`],
    ["comments.create", body => (client, options) => client.comments.create({ ...ids, body }, options), () => ({ text: "x" }),
      body => { body.text = lone; body.late = NaN; },
      `POST ${item}/comments {"text":"x"}`],
    ["reactions.replace", body => (client, options) => client.reactions.replace({ ...ids, itemCommentId: 4, body }, options), () => ({ reactions: [{ value: "1f44d" }] }),
      body => { body.reactions.push(lone); body.late = NaN; },
      `PUT ${item}/comments/4/reactions {"reactions":[{"value":"1f44d"}]}`],
    ["numbers a double cannot hold", body => fields(body), () => ({ n: JSON.rawJSON("9007199254740993"), f: [JSON.rawJSON("0.12345678901234567890123"), JSON.rawJSON("1.50")] }),
      body => { body.n = 1; body.f.pop(); },
      `PATCH ${item}/fields {"n":9007199254740993,"f":[0.12345678901234567890123,1.50]}`],
  ];
  for (const [label, write, make, spoil, wire] of rows) {
    // Changed as soon as the call returns, before anything was awaited.
    let { client, seen, options } = observed();
    let body = make();
    let pending = write(body)(client, options);
    spoil(body);
    await pending;
    assert.deepEqual(seen, { intercepted: 1, dispatched: 1, sent: [wire] }, label + " changed after the call");

    // Changed while the key is being resolved, which is the last await before the body is encoded.
    body = make();
    ({ client, seen, options } = observed({ apiKey: async () => { spoil(body); return apiKey; } }));
    await write(body)(client, options);
    assert.deepEqual(seen, { intercepted: 1, dispatched: 1, sent: [wire] }, label + " changed during key resolution");
  }

  // A property that answers differently each time it is read is read once, and that answer is sent.
  let reads = 0;
  const { client, seen, options } = observed();
  await fields({ get n() { return ++reads; } })(client, options);
  assert.deepEqual([reads, seen.sent], [1, [`PATCH ${item}/fields {"n":1}`]]);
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

// Header checks that fetch makes only once it is called would report a write that never left as possibly committed.
test("a header or idempotency key HTTP cannot carry is refused before the dispatch callback and fetch, from the caller and from the interceptor", { timeout: 30_000 }, async () => {
  const value = text => ({ "X-Team": "a" + text + "b" });
  for (const bad of ["\u0001", "\b", "\u001b", "\u007f", "\0", "\n", "\r\n", "\u0100"]) {
    for (const [label, intercepted, headers, rewrite] of [
      ["client and call", [0, 1], value(bad), undefined],
      ["interceptor object", [1], undefined, () => value(bad)],
      ["interceptor iterator", [1], undefined, () => Object.entries(value(bad))[Symbol.iterator]()],
      ["interceptor list of iterators", [1], undefined, () => Object.entries(value(bad)).map(pair => pair[Symbol.iterator]())],
    ]) {
      const seen = { intercepted: 0, dispatched: 0, sent: 0 };
      const client = new PlakyClient({ apiKey, maxRetries: 3, fetch: async () => { seen.sent++; return Response.json({ id: 3 }); },
        interceptors: { request: ({ url, init }) => { seen.intercepted++; return { url, init: rewrite ? { ...init, headers: rewrite() } : init }; } } });
      const error = await client.items.updateFields({ ...ids, body: { n: 1 } }, { ...(headers ? { headers } : {}), onBeforeDispatch() { seen.dispatched++; } })
        .then(() => assert.fail(label), caught => caught);
      const where = label + " " + JSON.stringify(bad);
      assert.ok(error instanceof TypeError, `${where}: ${error}`);
      assert.ok(intercepted.includes(seen.intercepted), where);
      assert.deepEqual([seen.dispatched, seen.sent], [0, 0], where);
    }
  }
  for (const idempotencyKey of ["", "  ", " a", "a ", "a\tb", "a\u007fb", "a\u00e9b", "a\nb"]) {
    const { client, seen, options } = observed();
    await assert.rejects(client.items.updateFields({ ...ids, body: { n: 1 } }, { ...options, idempotencyKey }), TypeError, JSON.stringify(idempotencyKey));
    assert.deepEqual(seen, { intercepted: 0, dispatched: 0, sent: [] }, JSON.stringify(idempotencyKey));
  }
});
