import assert from "node:assert/strict";
import { test } from "node:test";
import { PlakyClient, PlakyServerError, newIdempotencyKey } from "../esm/index.js";
import { resolveExplicitIdempotencyKey, resolveIdempotencyKey } from "../esm/runtime/idempotency.js";
import { request } from "../esm/runtime/http.js";

test("newIdempotencyKey produces unique values", () => {
  const a = newIdempotencyKey();
  const b = newIdempotencyKey();
  assert.notEqual(a, b);
  assert.match(a, /^idmp_/);
});

test("legacy resolver remains generated-by-default while explicit resolver never generates", () => {
  assert.match(resolveIdempotencyKey({}, undefined, "legacy"), /^legacy_/);
  assert.equal(resolveIdempotencyKey({ idempotencyKey: "params" }, { idempotencyKey: "options" }, "legacy"), "params");
  assert.equal(resolveExplicitIdempotencyKey({}, undefined), undefined);
  assert.equal(resolveExplicitIdempotencyKey({}, { idempotencyKey: "options" }), "options");
  assert.equal(resolveExplicitIdempotencyKey({ idempotencyKey: "params" }, { idempotencyKey: "options" }), "params");
});

test("client.items.create omits Idempotency-Key when caller omits", async () => {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = init;
    return new Response(JSON.stringify({ id: 1 }), { status: 201, headers: { "content-type": "application/json" } });
  };
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  await client.items.create({ spaceId: 1, boardId: 2, body: { title: "x" } });
  assert.equal(new Headers(captured.headers).get("idempotency-key"), null);
});

test("client.items.create honors caller-supplied Idempotency-Key", async () => {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = init;
    return new Response(JSON.stringify({ id: 1 }), { status: 201, headers: { "content-type": "application/json" } });
  };
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  await client.items.create({ spaceId: 1, boardId: 2, body: { title: "x" }, idempotencyKey: "my-key-001" });
  assert.equal(new Headers(captured.headers).get("idempotency-key"), "my-key-001");
});

test("client.items.create honors second-argument Idempotency-Key", async () => {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = init;
    return new Response(JSON.stringify({ id: 1 }), { status: 201, headers: { "content-type": "application/json" } });
  };
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  await client.items.create({ spaceId: 1, boardId: 2, body: { title: "x" } }, { idempotencyKey: "second-key-001" });
  assert.equal(new Headers(captured.headers).get("idempotency-key"), "second-key-001");
});

test("params Idempotency-Key wins over second-argument Idempotency-Key", async () => {
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = init;
    return new Response(JSON.stringify({ id: 1 }), { status: 201, headers: { "content-type": "application/json" } });
  };
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  await client.items.create(
    { spaceId: 1, boardId: 2, body: { title: "x" }, idempotencyKey: "params-key-001" },
    { idempotencyKey: "second-key-001" },
  );
  assert.equal(new Headers(captured.headers).get("idempotency-key"), "params-key-001");
});

test("every mutation is attempted once and sends only an explicit Idempotency-Key", async (t) => {
  const mutations = [
    ["items.create", (client, idempotencyKey, options) => client.items.create({ spaceId: 1, boardId: 2, body: { title: "x" }, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
    ["items.delete", (client, idempotencyKey, options) => client.items.delete({ spaceId: 1, boardId: 2, itemId: 3, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
    ["items.updateField", (client, idempotencyKey, options) => client.items.updateField({ spaceId: 1, boardId: 2, itemId: 3, itemFieldKey: "status", body: { value: "Done" }, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
    ["items.updateFields", (client, idempotencyKey, options) => client.items.updateFields({ spaceId: 1, boardId: 2, itemId: 3, body: { status: "Done" }, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
    ["comments.create", (client, idempotencyKey, options) => client.comments.create({ spaceId: 1, boardId: 2, itemId: 3, body: { text: "x" }, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
    ["comments.update", (client, idempotencyKey, options) => client.comments.update({ spaceId: 1, boardId: 2, itemId: 3, itemCommentId: 4, body: { text: "x" }, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
    ["comments.delete", (client, idempotencyKey, options) => client.comments.delete({ spaceId: 1, boardId: 2, itemId: 3, itemCommentId: 4, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
    ["reactions.replace", (client, idempotencyKey, options) => client.reactions.replace({ spaceId: 1, boardId: 2, itemId: 3, itemCommentId: 4, body: { reactions: [] }, ...(idempotencyKey ? { idempotencyKey } : {}) }, options)],
  ];

  for (const [name, invoke] of mutations) {
    for (const explicit of [false, true]) {
      await t.test(`${name} ${explicit ? "with" : "without"} explicit key`, async () => {
        let calls = 0;
        let captured;
        globalThis.fetch = async (_url, init) => {
          calls++;
          captured = init;
          return new Response(JSON.stringify({ message: "stop" }), {
            status: 500,
            headers: { "content-type": "application/json", "retry-after": "0" },
          });
        };
        const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x", maxRetries: 3 });
        const key = explicit ? "caller-key" : undefined;
        await assert.rejects(invoke(client, key, { maxRetries: 3 }), PlakyServerError);
        assert.equal(calls, 1);
        assert.equal(new Headers(captured.headers).get("idempotency-key"), explicit ? "caller-key" : null);
      });
    }
  }
});

// Only U+0020 to U+007E reaches the wire the same way from every client: fetch sends tab, DEL and
// U+0080 to U+00FF as single bytes, and other runtimes encode them as UTF-8 or refuse them.
const refusedKey = error => error instanceof TypeError &&
  error.message === "idempotencyKey must be printable ASCII (U+0020 to U+007E), and must not be blank or have spaces around it";
const unprintable = ["a\tb", "a\x7fb", "a\u0080b", "aéb", "aĀb", "a\r\nb", "a\0b", "\u{1f600}", "key\n", " a", "a ", " a b "];
const badKeys = ["", " ", "   ", ...unprintable, 7, true, {}];
const ids = { spaceId: 1, boardId: 2, itemId: 3, itemCommentId: 4, itemGroupId: 5, itemFileId: 6 };

// Every public call that can carry an idempotency key, with otherwise valid arguments.
const keyedCalls = {
  "items.create": (client, key, options) => client.items.create({ ...ids, body: { title: "x" }, ...key }, options),
  "items.create dry run": (client, key, options) => client.items.create({ ...ids, body: { title: "x" }, dryRun: true, ...key }, options),
  "items.moveToGroup": (client, key, options) => client.items.moveToGroup({ ...ids, body: { itemGroupId: 5 }, ...key }, options),
  "items.moveToGroup dry run": (client, key, options) => client.items.moveToGroup({ ...ids, body: { itemGroupId: 5 }, dryRun: true, ...key }, options),
  "items.overrideSubscriptions": (client, key, options) => client.items.overrideSubscriptions({ ...ids, body: { userIds: [1], teamIds: [] }, ...key }, options),
  "items.overrideSubscriptions dry run": (client, key, options) => client.items.overrideSubscriptions({ ...ids, body: { userIds: [1], teamIds: [] }, dryRun: true, ...key }, options),
  "items.updateFields": (client, key, options) => client.items.updateFields({ ...ids, body: { status: "Done" }, ...key }, options),
  "items.updateFields dry run": (client, key, options) => client.items.updateFields({ ...ids, body: { status: "Done" }, dryRun: true, ...key }, options),
  "items.updateField": (client, key, options) => client.items.updateField({ ...ids, itemFieldKey: "status", body: { value: "Done" }, ...key }, options),
  "items.delete": (client, key, options) => client.items.delete({ ...ids, ...key }, options),
  "comments.create": (client, key, options) => client.comments.create({ ...ids, body: { text: "x" }, ...key }, options),
  "comments.update": (client, key, options) => client.comments.update({ ...ids, body: { text: "x" }, ...key }, options),
  "comments.delete": (client, key, options) => client.comments.delete({ ...ids, ...key }, options),
  "reactions.replace": (client, key, options) => client.reactions.replace({ ...ids, body: { reactions: [] }, ...key }, options),
  "itemGroups.create": (client, key, options) => client.itemGroups.create({ ...ids, body: { title: "t", color: "#112233" }, ...key }, options),
  "itemGroups.update": (client, key, options) => client.itemGroups.update({ ...ids, body: { title: "t", color: "#112233", ranking: "a" }, ...key }, options),
  "itemGroups.delete": (client, key, options) => client.itemGroups.delete({ ...ids, ...key }, options),
  "itemGroups.archive": (client, key, options) => client.itemGroups.archive({ ...ids, ...key }, options),
  "itemFiles.upload": (client, key, options) => client.itemFiles.upload({ ...ids, file: new Blob(["x"]), fileName: "a.txt", ...key }, options),
  "itemFiles.update": (client, key, options) => client.itemFiles.update({ ...ids, body: { name: "a.txt" }, ...key }, options),
  "itemFiles.delete": (client, key, options) => client.itemFiles.delete({ ...ids, ...key }, options),
};
const rawWrite = { method: "POST", path: "/v1/public/echo", body: { a: 1 }, expectedStatuses: [200, 201] };

function keyClient(clientOptions = {}) {
  const seen = { keys: [], interceptor: 0, dispatch: 0 };
  const client = new PlakyClient({
    apiKey: "test-api-key", serverURL: "https://x", maxRetries: 0, ...clientOptions,
    fetch: async (_url, init) => {
      seen.keys.push(new Headers(init.headers).get("idempotency-key"));
      return Response.json({ id: 1, reactions: [] }, { status: init.method === "POST" && !String(_url).includes("/comments") ? 201 : 200 });
    },
    interceptors: { request(context) { seen.interceptor++; return context; } },
  });
  return { client, seen, options: { onBeforeDispatch() { seen.dispatch++; } } };
}

test("every call that can carry an idempotency key is listed, and each sends a printable one", async () => {
  const { client, seen, options } = keyClient();
  const writes = Object.entries(client).flatMap(([owner, resource]) => (resource?.constructor?.name ?? "").endsWith("Resource")
    ? Object.getOwnPropertyNames(Object.getPrototypeOf(resource)).filter(name => /^(create|update|delete|archive|replace|upload|moveToGroup|overrideSubscriptions)/.test(name)).map(name => `${owner}.${name}`)
    : []);
  assert.deepEqual(writes.filter(name => !(name in keyedCalls)), []);
  for (const [name, call] of Object.entries(keyedCalls)) {
    const before = seen.keys.length;
    await call(client, { idempotencyKey: `in params ~ ${name}` }, options);
    await call(client, {}, { ...options, idempotencyKey: "in options" });
    assert.deepEqual(seen.keys.slice(before), name.endsWith("dry run") ? [] : [`in params ~ ${name}`, "in options"], name);
  }
  await client.request(rawWrite, { ...options, idempotencyKey: "!~ raw" });
  await request(rawWrite, { ...client.requestOptions(options), idempotencyKey: "runtime" });
  await client.request(rawWrite, { ...options, headers: { "Idempotency-Key": "from headers" }, idempotencyKey: "from the option" });
  await client.request(rawWrite, { ...options, headers: { "Idempotency-Key": "" }, idempotencyKey: "kept" });
  await client.request(rawWrite, { ...options, headers: { "Idempotency-Key": "  " } });
  assert.deepEqual(seen.keys.slice(-5), ["!~ raw", "runtime", "from headers", "kept", null]);
  // Headers that can be read only once still arrive after the key among them has been checked.
  const once = function* () { yield ["Idempotency-Key", "read once"]; };
  await client.request(rawWrite, { ...options, headers: once() });
  await client.request(rawWrite, { ...options, headers: () => new Map([["idempotency-key", "from a map"]]) });
  assert.deepEqual(seen.keys.slice(-2), ["read once", "from a map"]);
  // So do pairs that can each be read only once, from the call and from an interceptor.
  const pair = () => ["Idempotency-Key", "a pair read once"][Symbol.iterator]();
  await client.request(rawWrite, { ...options, headers: [pair()] });
  let sent;
  const intercepted = new PlakyClient({
    apiKey: "test-api-key", maxRetries: 0,
    fetch: async (_url, init) => { sent = new Headers(init.headers).get("idempotency-key"); return Response.json({ id: 1 }); },
    interceptors: { request: ({ url, init }) => ({ url, init: { ...init, headers: [pair()] } }) },
  });
  await intercepted.request(rawWrite);
  assert.deepEqual([seen.keys.at(-1), sent], ["a pair read once", "a pair read once"]);
});

test("an idempotency key that is blank or not printable ASCII is refused before the interceptor and dispatch, and never echoed", async () => {
  const { client, seen, options } = keyClient();
  for (const bad of badKeys) {
    const label = `key ${JSON.stringify(bad)}`;
    for (const [name, call] of Object.entries(keyedCalls)) {
      await assert.rejects(call(client, { idempotencyKey: bad }, options), refusedKey, `${name} in params, ${label}`);
      await assert.rejects(call(client, {}, { ...options, idempotencyKey: bad }), refusedKey, `${name} in options, ${label}`);
    }
    await assert.rejects(client.request(rawWrite, { ...options, idempotencyKey: bad }), refusedKey, `client.request, ${label}`);
    await assert.rejects(client.requestWithResponse(rawWrite, { ...options, idempotencyKey: bad }), refusedKey, `client.requestWithResponse, ${label}`);
    await assert.rejects(request(rawWrite, { ...client.requestOptions(options), idempotencyKey: bad }), refusedKey, `runtime request, ${label}`);
    await assert.rejects(client.request({ ...rawWrite, method: "GET", body: undefined }, { ...options, idempotencyKey: bad }), refusedKey, `a read, ${label}`);
  }
  // The same header supplied through `headers` follows the same rule. An empty value there removes the header.
  for (const bad of unprintable) {
    const label = `header ${JSON.stringify(bad)}`;
    for (const headers of [{ "Idempotency-Key": bad }, { "idempotency-key": bad }, [["IDEMPOTENCY-KEY", bad]], () => ({ "Idempotency-Key": bad }), async () => [["Idempotency-Key", bad]],
      () => new Map([["Idempotency-Key", bad]]), () => [["Idempotency-Key", bad]].values(), () => [["Idempotency-Key", bad].values()]]) {
      await assert.rejects(client.request(rawWrite, { ...options, headers }), refusedKey, label);
      const { client: configured, options: configuredOptions } = keyClient({ headers });
      await assert.rejects(configured.items.delete(ids, configuredOptions), refusedKey, label);
    }
  }
  assert.deepEqual(seen, { keys: [], interceptor: 0, dispatch: 0 });
  assert.throws(() => resolveExplicitIdempotencyKey({ idempotencyKey: "aé" }, undefined), refusedKey);
  assert.throws(() => resolveExplicitIdempotencyKey({}, { idempotencyKey: "" }), refusedKey);
  assert.throws(() => resolveIdempotencyKey({ idempotencyKey: " " }, undefined, "legacy"), refusedKey);
  assert.throws(() => resolveIdempotencyKey({}, undefined, "café"), refusedKey);
});
