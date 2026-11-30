import assert from "node:assert/strict";
import { Console } from "node:console";
import { createServer } from "node:http";
import { Writable } from "node:stream";
import { after, before, test } from "node:test";
import { format, inspect } from "node:util";
import metadata from "../../openapi/plaky115-operation-metadata.json" with { type: "json" };
import * as sdk from "../esm/index.js";
import { request, requestWithResponse } from "../esm/runtime/http.js";
import * as redaction from "../esm/runtime/redact.js";

const { PlakyApiError, PlakyClient, PlakyConnectionError, PlakyDecodeError, redact, redactRecord } = sdk;

const MARKER = "[REDACTED_PLAKY_API_KEY]";
let serial = 0;
const opaqueKey = (label) => ["opaque", label, String(++serial).padStart(4, "0"), "0123456789abcdef"].join("-");

let server;
let serverURL;

before(async () => {
  server = createServer((req, res) => {
    const key = String(req.headers["x-api-key"]);
    const route = new URL(req.url, "http://127.0.0.1").pathname;
    if (route === "/json") {
      res.writeHead(400, { "content-type": "application/json", "x-request-id": `req-${key}` });
      res.end(JSON.stringify({ errorCode: key, errorLabel: `LABEL ${key}`, message: `Key ${key} was rejected.`, status: 400 }));
    } else if (route === "/violations") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ errorCode: 1, errorLabel: "INVALID_ARGUMENT", violations: [{ fieldName: key, message: `bad ${key}` }] }));
    } else if (route === "/problem") {
      res.writeHead(404, { "content-type": "application/problem+json" });
      res.end(JSON.stringify({ title: key, detail: `No route for ${key}`, instance: `/keys/${key}`, type: key, status: 404 }));
    } else if (route === "/text") {
      res.writeHead(502, { "content-type": "text/plain" });
      res.end(`upstream proxy rejected credential ${key}`);
    } else if (route === "/header") {
      res.writeHead(404, { "x-request-id": key });
      res.end();
    } else if (route === "/ok-text") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${key} is not JSON`);
    } else {
      res.writeHead(200, { "content-type": "application/json", "x-request-id": key });
      res.end("{}");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverURL = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function presentations(error) {
  const texts = [];
  for (let current = error, depth = 0; current !== undefined && current !== null && depth < 8; current = current.cause, depth++) {
    texts.push(String(current), inspect(current, { depth: 8 }));
    if (current instanceof Error) texts.push(current.message, String(current.stack), JSON.stringify(current));
    if (current instanceof PlakyApiError) {
      texts.push(JSON.stringify(current.problem), String(current.requestId), String(current.code), current.url);
    }
  }
  return texts;
}

function assertNeverPresented(error, key) {
  for (const text of presentations(error)) {
    assert.ok(!text.includes(key), `configured key was presented in: ${text.replaceAll(key, "<KEY>")}`);
  }
}

async function failure(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

test("a reflected key of any format is absent from API error presentations", async () => {
  for (const route of ["/json", "/violations", "/problem", "/text", "/header"]) {
    const key = opaqueKey("reflected");
    const client = new PlakyClient({ apiKey: key, serverURL, maxRetries: 0 });
    const error = await failure(client.request({ method: "GET", path: route, operationId: "reflect" }));
    assert.ok(error instanceof PlakyApiError, route);
    assertNeverPresented(error, key);
    if (route === "/json") {
      assert.equal(error.message, `Key ${MARKER} was rejected.`);
      assert.equal(error.requestId, `req-${MARKER}`);
      assert.equal(error.code, MARKER);
      assert.equal(error.problem.label, `LABEL ${MARKER}`);
    }
    if (route === "/violations") assert.deepEqual(error.problem.violations, [{ fieldName: MARKER, message: `bad ${MARKER}` }]);
    if (route === "/text") assert.equal(error.message, `upstream proxy rejected credential ${MARKER}`);
    if (route === "/header") assert.equal(error.requestId, MARKER);
  }
});

test("a key that needs JSON escaping is redacted in records and serialized text", async () => {
  const key = `tenant\\7 "quoted" ${opaqueKey("escaped")}`;
  const client = new PlakyClient({ apiKey: key, serverURL, maxRetries: 0 });
  const error = await failure(client.request({ method: "GET", path: "/violations", operationId: "reflect" }));
  assertNeverPresented(error, key);
  assert.deepEqual(error.problem.violations, [{ fieldName: MARKER, message: `bad ${MARKER}` }]);
  assert.deepEqual(redactRecord({ nested: [key, `x${key}y`] }), { nested: [MARKER, `x${MARKER}y`] });
  assert.equal(redact(JSON.stringify({ key })), JSON.stringify({ key: MARKER }));
});

test("a reflected key is absent from decode errors, their causes and success metadata", async () => {
  const key = opaqueKey("decode");
  const client = new PlakyClient({ apiKey: key, serverURL, maxRetries: 0 });
  const error = await failure(client.request({ method: "GET", path: "/ok-text", operationId: "reflect" }));
  assert.ok(error instanceof PlakyDecodeError);
  assert.ok(error.cause instanceof SyntaxError);
  assertNeverPresented(error, key);
  assertNeverPresented(error, key.slice(0, 8));

  const response = await client.requestWithResponse({ method: "GET", path: "/ok", operationId: "reflect" });
  assert.equal(response.requestId, MARKER);
});

test("a transport failure that quotes the key keeps its type but not the key", async () => {
  const key = opaqueKey("transport");
  const inner = new RangeError(`socket closed while sending ${key}`);
  const outer = new TypeError(`fetch failed for X-API-Key ${key}`, { cause: inner });
  outer.code = "UND_ERR_SOCKET";
  const error = await failure(request(
    { method: "GET", path: "/v1/public/spaces" },
    { apiKey: key, serverURL: "https://example.test", fetch: async () => { throw outer; } },
  ));
  assert.ok(error instanceof PlakyConnectionError);
  assertNeverPresented(error, key);
  assert.ok(error.cause instanceof TypeError);
  assert.equal(error.cause.message, `fetch failed for X-API-Key ${MARKER}`);
  assert.equal(error.cause.code, "UND_ERR_SOCKET");
  assert.ok(error.cause.cause instanceof RangeError);
  assert.equal(outer.message, `fetch failed for X-API-Key ${key}`);

  const plain = Object.assign(new TypeError("fetch failed"), { code: "ECONNRESET", errno: -54, syscall: "read" });
  const untouched = await failure(request(
    { method: "GET", path: "/v1/public/spaces" },
    { apiKey: key, serverURL: "https://example.test", fetch: async () => { throw plain; } },
  ));
  assert.equal(untouched.cause, plain);
});

test("a transport failure that carries the request or nested failures does not present the key", async () => {
  const key = opaqueKey("carried");
  const thrown = [
    Object.assign(new TypeError("fetch failed"), { config: { headers: new Headers({ "X-API-Key": key }) } }),
    Object.assign(new TypeError("fetch failed"), { config: { headers: { "X-API-Key": key } } }),
    Object.assign(new TypeError("fetch failed"), { requestLine: `GET / X-API-Key: ${key}` }),
    new AggregateError([new Error(`connect failed with ${key}`)], "all attempts failed"),
  ];
  for (const cause of thrown) {
    const error = await failure(request(
      { method: "GET", path: "/v1/public/spaces" },
      { apiKey: key, serverURL: "https://example.test", fetch: async () => { throw cause; } },
    ));
    assert.ok(error instanceof PlakyConnectionError);
    assertNeverPresented(error, key);
    assert.notEqual(error.cause, cause);
    assert.equal(Object.getPrototypeOf(error.cause), Object.getPrototypeOf(cause));
    assert.equal(error.cause.message, cause.message);
  }
});

test("every key an API key provider returns is redacted, including after rotation", async () => {
  const keys = [opaqueKey("rotation"), opaqueKey("rotation")];
  let calls = 0;
  const options = { apiKey: async () => keys[calls++ % keys.length], serverURL, maxRetries: 0 };
  assert.equal(redact(keys[0]), keys[0]);
  const first = await failure(requestWithResponse({ method: "GET", path: "/text" }, options));
  const second = await failure(requestWithResponse({ method: "GET", path: "/text" }, options));
  for (const error of [first, second]) for (const key of keys) assertNeverPresented(error, key);
  assert.equal(redact(`a ${keys[0]} b ${keys[1]} c`), `a ${MARKER} b ${MARKER} c`);
});

test("short configured values do not mangle ordinary text", () => {
  for (const apiKey of ["test", "key", "abc1234", "  abc1234  "]) {
    new PlakyClient({ apiKey });
    const text = `a ${apiKey.trim()} of testing keys abc12345`;
    assert.equal(redact(text), text);
  }
});

test("redaction stays idempotent when a configured value is part of the marker", () => {
  new PlakyClient({ apiKey: MARKER.slice(1, -1) });
  const once = redact(`before ${opaqueKey("unconfigured")} ${MARKER} after`);
  assert.equal(redact(once), once);
  assert.equal(redact(MARKER), MARKER);
});

test("a well-formed key is redacted by the pattern exactly as before", () => {
  const wellFormed = ["pl", "k_", "Ab09-configured_value"].join("");
  const before = [redact(`${wellFormed}`), redact(`${wellFormed}TAIL`), redact(`x ${wellFormed}.rest`)];
  new PlakyClient({ apiKey: wellFormed });
  assert.deepEqual([redact(`${wellFormed}`), redact(`${wellFormed}TAIL`), redact(`x ${wellFormed}.rest`)], before);
  assert.deepEqual(before, [MARKER, MARKER, `x ${MARKER}.rest`]);

  const extended = `${wellFormed}.signature+tail==`;
  new PlakyClient({ apiKey: extended });
  assert.equal(redact(`key=${extended};`), `key=${MARKER};`);
});

test("remembered keys are bounded and the most recently configured ones are kept", () => {
  const oldest = opaqueKey("bounded");
  const reused = opaqueKey("bounded");
  new PlakyClient({ apiKey: oldest });
  new PlakyClient({ apiKey: reused });
  let newest;
  for (let index = 0; index < 500; index++) {
    newest = opaqueKey("bounded");
    new PlakyClient({ apiKey: newest });
    if (index % 10 === 0) new PlakyClient({ apiKey: reused });
  }
  assert.equal(redact(newest), MARKER);
  assert.equal(redact(reused), MARKER);
  assert.equal(redact(oldest), oldest);

  // Configured again, the oldest of the 64 is the newest of them.
  const again = opaqueKey("bounded");
  new PlakyClient({ apiKey: again });
  for (let index = 0; index < 63; index++) new PlakyClient({ apiKey: opaqueKey("bounded") });
  assert.equal(redact(again), MARKER);
  new PlakyClient({ apiKey: again });
  for (let index = 0; index < 10; index++) new PlakyClient({ apiKey: opaqueKey("bounded") });
  assert.equal(redact(again), MARKER);
});

test("the remembered keys are not reachable from the public surface", () => {
  assert.deepEqual(Object.keys(redaction).sort(), ["redact", "redactRecord"]);
  assert.deepEqual(Object.keys(sdk).filter((name) => /secret|remember|apikey/i.test(name)), []);
  const key = opaqueKey("surface");
  new PlakyClient({ apiKey: key });
  assert.equal(redact(key), MARKER);
  for (const [name, value] of Object.entries({ ...sdk, ...redaction })) {
    assert.ok(!inspect(value, { depth: 6, showHidden: true }).includes(key), name);
  }
});

const digitsKey = "444477777";

test("a digits-only key never corrupts numbers or decimal IDs in a record", async () => {
  new PlakyClient({ apiKey: digitsKey });
  assert.deepEqual(redactRecord({ id: 914444777773 }), { id: 914444777773 });
  const record = {
    id: 914444777773, exact: "9223372036444477777", negative: -1444477777, fraction: 4444.77777,
    nested: [{ userId: 4444777770, ok: true, none: null }], 914444777773: "numeric property name",
  };
  assert.deepEqual(redactRecord(record), record);

  const client = new PlakyClient({ apiKey: digitsKey, maxRetries: 0, fetch: async () => Response.json(
    { errorCode: 914444777773, errorLabel: "INVALID_ARGUMENT", violations: [{ fieldName: "f", message: "m", row: 914444777773 }] },
    { status: 400 },
  ) });
  const error = await failure(client.request({ method: "GET", path: "/", operationId: "reflect" }));
  assert.ok(error instanceof PlakyApiError, String(error));
  assert.equal(error.code, 914444777773);
  assert.deepEqual(error.problem.violations, [{ fieldName: "f", message: "m", row: 914444777773 }]);
});

test("a digits-only key is still redacted in strings, property names and exact matches", () => {
  new PlakyClient({ apiKey: digitsKey });
  assert.deepEqual(
    redactRecord({ note: `sent ${digitsKey}.`, [`k${digitsKey}`]: 1, padded: `00${digitsKey}`, list: [`${digitsKey}x`] }),
    { note: `sent ${MARKER}.`, [`k${MARKER}`]: 1, padded: `00${MARKER}`, list: [`${MARKER}x`] },
  );
  assert.deepEqual(
    redactRecord({ number: Number(digitsKey), string: digitsKey, [digitsKey]: "name", other: Number(digitsKey) + 1 }),
    { number: MARKER, string: MARKER, [MARKER]: "name", other: Number(digitsKey) + 1 },
  );
  assert.equal(redact(`X-API-Key: ${digitsKey}`), `X-API-Key: ${MARKER}`);
});

test("a key shaped like JSON syntax is matched inside strings only, never across structure", () => {
  const spanning = 'tenant","role":"admin';
  const escaped = `q"u\\o ${opaqueKey("syntax")}`;
  new PlakyClient({ apiKey: spanning });
  new PlakyClient({ apiKey: escaped });
  const source = '{"name":"tenant","role":"admin","list":["tenant","role","admin"],"__proto__":{"name":"tenant","role":"admin"}}';
  const redacted = redactRecord(JSON.parse(source));
  assert.equal(JSON.stringify(redacted), source);
  assert.equal(Object.getPrototypeOf(redacted), Object.prototype);
  assert.deepEqual(
    redactRecord({ [escaped]: escaped, embedded: JSON.stringify({ key: escaped }), [spanning]: [spanning] }),
    { [MARKER]: [MARKER], embedded: JSON.stringify({ key: MARKER }) },
  );
});

test("redactRecord accepts every nesting depth JSON itself accepts", () => {
  new PlakyClient({ apiKey: digitsKey });
  const depths = [];
  for (const depth of [1_000, 10_000, 100_000]) {
    let deep = `${digitsKey}.`;
    for (let level = 0; level < depth; level++) deep = level % 2 === 0 ? [deep] : { [`n${digitsKey}`]: deep };
    try {
      JSON.parse(JSON.stringify(deep));
    } catch {
      continue;
    }
    let leaf = redactRecord(deep);
    while (typeof leaf === "object") leaf = Array.isArray(leaf) ? leaf[0] : leaf[`n${MARKER}`];
    assert.equal(leaf, `${MARKER}.`, `depth ${depth}`);
    depths.push(depth);
  }
  assert.ok(depths.includes(1_000));
});

test("mutation receipts keep an exact target ID that contains a digits-only key", async () => {
  const exact = "914444777773";
  const client = new PlakyClient({ apiKey: digitsKey, serverURL: "https://example.test", maxRetries: 0, fetch: async (url, init) => {
    const id = new URL(url).pathname.split("/").findLast((part) => /^\d+$/.test(part));
    if (init.method === "GET") return Response.json({ id: Number(id), title: "Entity" });
    if (id === exact) return Response.json({ id: Number(id) });
    return Response.json({ errorCode: 1, errorLabel: "ITEM_NOT_FOUND", message: `No item for ${digitsKey}.`, status: 404 }, { status: 404 });
  } });
  const receipts = await sdk.bulkUpdateItems(client, { space: 1, board: 2, updates: [
    { itemId: exact, body: { a: 1 } }, { itemId: digitsKey, body: { a: 1 } }, { itemId: 7, body: { a: 1 } },
  ] });
  assert.deepEqual(receipts.map((receipt) => [receipt.status, receipt.targetIds.itemId, receipt.error?.message]), [
    ["completed", exact, undefined],
    ["failed", MARKER, `No item for ${MARKER}.`],
    ["failed", "7", `No item for ${MARKER}.`],
  ]);
  const { PlakyPartialMutationError } = sdk;
  const partial = new PlakyPartialMutationError("stopped", receipts, { failedIndex: 1 });
  assert.equal(partial.receipts[0].targetIds.itemId, exact);
});

test("redactRecord leaves a listed constant alone only as an exact property name or string value", () => {
  const name = opaqueKey("name");
  const value = opaqueKey("value");
  const digits = "5550001234";
  for (const key of [name, value, digits]) new PlakyClient({ apiKey: key });
  const record = {
    [name]: value, other: name, list: [value, `x${value}`, name], [`x${name}`]: 1, nested: { [value]: name, [name]: `${value}.` },
    id: Number(digits), text: digits,
  };
  const keep = { keepNames: new Set([name]), keepValues: new Set([value, digits]) };
  assert.deepEqual(redactRecord(record, keep), {
    [name]: value, other: MARKER, list: [value, `x${MARKER}`, MARKER], [`x${MARKER}`]: 1, nested: { [MARKER]: MARKER, [name]: `${MARKER}.` },
    id: MARKER, text: digits,
  });
  assert.deepEqual(redactRecord({ [name]: value, text: digits }), { [MARKER]: MARKER, text: MARKER });
  assert.deepEqual(redactRecord({ [name]: value }, {}), { [MARKER]: MARKER });
  assert.deepEqual(redactRecord({ [name]: value }, { keepNames: new Set([value]), keepValues: new Set([name]) }), { [MARKER]: MARKER });
});

// Every way a value is commonly looked at without asking for the key by name.
function views(subject) {
  const attempt = (run) => {
    try {
      return run();
    } catch (error) {
      return `${String(error)}\n${error.stack}`;
    }
  };
  const lines = [];
  const logger = new Console(new Writable({ write(chunk, _encoding, done) { lines.push(String(chunk)); done(); } }));
  logger.log(subject);
  logger.dir(subject, { depth: null, showHidden: true });
  const deep = (value) => inspect(value, { depth: Infinity, showHidden: true, getters: true });
  const enumerated = [];
  for (const name in subject) enumerated.push(name, attempt(() => deep(subject[name])));
  return [
    ...lines, inspect(subject), deep(subject), format("%o %O %j %s", subject, subject, subject, subject),
    attempt(() => JSON.stringify(subject)), attempt(() => deep(structuredClone(subject))),
    deep({ ...subject }), attempt(() => JSON.stringify({ ...subject })), deep(Object.assign({}, subject)),
    deep(Object.entries(subject)), deep(Object.getOwnPropertyDescriptors(subject)), ...enumerated,
  ];
}

test("the configured key cannot be read off the client, a resource or an options object by inspecting, logging, serializing, cloning or spreading", async () => {
  const key = opaqueKey("printable");
  const sent = [];
  const fetch = async (_url, init) => { sent.push(new Headers(init.headers).get("x-api-key")); return Response.json({ id: 1 }); };
  for (const [label, client] of Object.entries({
    plain: new PlakyClient({ apiKey: key }),
    configured: new PlakyClient({ apiKey: key, serverURL: "https://example.test", fetch, headers: { "x-trace": "1" }, interceptors: {}, userAgent: "fixture" }),
    derived: new PlakyClient({ apiKey: key }).withOptions({ timeoutMs: 5 }),
  })) {
    const resources = Object.entries(client).filter(([, value]) => (value?.constructor?.name ?? "").endsWith("Resource"));
    assert.equal(resources.length, 9);
    const subjects = {
      client, options: client.options, requestOptions: client.requestOptions(),
      "requestOptions with overrides": client.requestOptions({ timeoutMs: 5, headers: { a: "b" }, idempotencyKey: "k" }),
      ...Object.fromEntries(resources),
    };
    for (const [name, subject] of Object.entries(subjects)) {
      for (const [index, view] of views(subject).entries()) {
        assert.ok(!view.includes(key), `${label} ${name}, view ${index}: ${view.replaceAll(key, "<KEY>").slice(0, 300)}`);
      }
    }
  }

  // The key stays available to code that asks for it, and both option objects still work when copied.
  const client = new PlakyClient({ apiKey: key, serverURL: "https://example.test", fetch });
  assert.equal(client.options.apiKey(), key);
  assert.equal(client.withOptions({ timeoutMs: 5 }).options.apiKey, client.options.apiKey);
  assert.equal(client.requestOptions().apiKey(), key);
  await request({ method: "GET", path: "/v1/public/users/me" }, { ...client.requestOptions(), timeoutMs: 1_000 });
  await new PlakyClient({ ...client.options }).users.me();
  const rotated = opaqueKey("printable");
  client.options.apiKey = rotated;
  await client.users.me();
  Object.assign(client.options, { apiKey: rotated });
  assert.equal(client.options.apiKey(), rotated);
  for (const subject of [client, client.options, client.requestOptions(), client.items]) {
    for (const [index, view] of views(subject).entries()) {
      assert.ok(!view.includes(rotated), `after assigning a key, view ${index}: ${view.replaceAll(rotated, "<KEY>").slice(0, 300)}`);
    }
  }
  const provider = () => key;
  assert.equal(new PlakyClient({ apiKey: provider }).options.apiKey, provider);
  assert.equal(new PlakyClient({ apiKey: provider }).requestOptions().apiKey, provider);
  assert.deepEqual(sent, [key, key, rotated]);
});

test("a request in flight keeps its own key redacted however many other keys the process uses meanwhile", async () => {
  const reflect = (key) => new Response(
    JSON.stringify({ errorCode: key, errorLabel: `LABEL ${key}`, message: `Key ${key} was rejected.`, status: 400, violations: [{ fieldName: key, message: `bad ${key}` }] }),
    { status: 400, headers: { "content-type": "application/json", "x-request-id": `req-${key}` } });
  const outcomes = {
    "an API error": { reply: reflect, type: PlakyApiError },
    "a decode error": { reply: (key) => new Response(`${key} is not JSON`, { status: 200, headers: { "x-request-id": key } }), type: PlakyDecodeError },
    "a transport failure": { reply: (key) => { throw new TypeError(`fetch failed for X-API-Key ${key}`, { cause: new RangeError(`socket ${key}`) }); }, type: PlakyConnectionError },
  };
  for (const [label, { reply, type }] of Object.entries(outcomes)) {
    for (const provider of [false, true]) {
      const key = opaqueKey("in-flight");
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      let started;
      const reached = new Promise((resolve) => { started = resolve; });
      const client = new PlakyClient({
        apiKey: provider ? async () => key : key, serverURL: "https://example.test", maxRetries: 0,
        fetch: async () => { started(); await held; return reply(key); },
      });
      const pending = failure(client.request({ method: "GET", path: "/reflect", operationId: "reflect" }));
      await reached;
      for (let index = 0; index < 200; index++) {
        const other = new PlakyClient({ apiKey: opaqueKey("other"), serverURL: "https://example.test", maxRetries: 0, fetch: async () => Response.json({ id: 1 }) });
        await other.users.me();
      }
      release();
      const error = await pending;
      assert.ok(error instanceof type, `${label}: ${error}`);
      assertNeverPresented(error, key);
      if (type === PlakyApiError) {
        assert.equal(error.message, `Key ${MARKER} was rejected.`);
        assert.equal(error.requestId, `req-${MARKER}`);
        assert.deepEqual(error.problem.violations, [{ fieldName: MARKER, message: `bad ${MARKER}` }]);
      }
      // The request hands its key back as the most recently used one.
      assert.equal(redact(`after ${key}`), `after ${MARKER}`, label);
    }
  }
});

test("a response received while 200 other keys are in use carries a redacted request ID", async () => {
  const key = opaqueKey("in-flight");
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let started;
  const reached = new Promise((resolve) => { started = resolve; });
  const client = new PlakyClient({ apiKey: key, serverURL: "https://example.test", fetch: async () => {
    started();
    await held;
    return Response.json({}, { headers: { "x-request-id": `req-${key}` } });
  } });
  const pending = client.requestWithResponse({ method: "GET", path: "/ok" });
  await reached;
  for (let index = 0; index < 200; index++) new PlakyClient({ apiKey: opaqueKey("other") });
  release();
  assert.equal((await pending).requestId, `req-${MARKER}`);
});

test("context-free redaction knows the 64 most recently used keys and no request in flight is counted against them", async () => {
  const stale = opaqueKey("stale");
  new PlakyClient({ apiKey: stale });
  const inFlight = [];
  const releases = [];
  for (let index = 0; index < 100; index++) {
    const key = opaqueKey("held");
    const client = new PlakyClient({ apiKey: key, serverURL: "https://example.test", fetch: () => new Promise((resolve) => { releases.push(() => resolve(Response.json({ id: 1 }))); }) });
    inFlight.push([key, client.users.me()]);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(releases.length, 100);
  for (const [key] of inFlight) assert.equal(redact(key), MARKER);
  assert.equal(redact(stale), stale);
  for (const respond of releases) respond();
  await Promise.all(inFlight.map(([, pending]) => pending));
  const known = inFlight.filter(([key]) => redact(key) === MARKER);
  assert.equal(known.length, 64);
});

test("a key a provider returns after its request has settled is not held for the life of the process", async () => {
  const key = opaqueKey("late");
  let fetched = 0;
  let resolveKey;
  const client = new PlakyClient({
    apiKey: () => new Promise((resolve) => { resolveKey = resolve; }),
    serverURL: "https://example.test", timeoutMs: 5, maxRetries: 0,
    fetch: async () => { fetched++; return Response.json({ id: 1 }); },
  });
  const error = await failure(client.users.me());
  assert.equal(error.name, "PlakyTimeoutError");
  resolveKey(key);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetched, 0);
  assert.equal(redact(key), MARKER);
  for (let index = 0; index < 64; index++) new PlakyClient({ apiKey: opaqueKey("other") });
  assert.equal(redact(key), key);
});

// Runs last: it configures words of the SDK's own vocabulary as keys.
test("a receipt keeps an operation ID, a target-ID name and an error name that equal a configured key, and redacts everything else", () => {
  const { PlakyPartialMutationError } = sdk;
  const frozen = (receipt) => new PlakyPartialMutationError("stopped", [{
    operation: "createItem", index: 0, status: "failed", attempted: false, mayHaveCommitted: false, phase: "preflight", targetIds: {}, ...receipt,
  }]).receipts[0];
  // A key is tracked from 8 characters; a shorter word is never replaced anywhere.
  const marked = (word) => (word.length >= 8 ? MARKER : word);
  assert.equal(metadata.operations.length, 35);
  const operations = [...metadata.operations.map((operation) => operation.operationId), "items.updateFields"];
  const targetNames = [...new Set(metadata.operations.flatMap((operation) => [
    ...(operation.parameters ?? []).filter((parameter) => parameter.in === "path").map((parameter) => parameter.name),
    ...(operation.request?.targetIdProperties ?? []),
  ])), "commentId"];
  const errorNames = [
    ...Object.entries(sdk).filter(([, value]) => typeof value === "function" && value.prototype instanceof Error).map(([name]) => name),
    ...[Error, TypeError, RangeError, SyntaxError].map((type) => type.name),
  ];
  assert.ok(targetNames.includes("itemCommentId") && targetNames.includes("repliesToId") && errorNames.length >= 28, `${targetNames} ${errorNames}`);

  for (const word of operations) {
    new PlakyClient({ apiKey: word });
    const receipt = frozen({ operation: word, targetIds: { [`x${word}`]: word }, error: { name: `Not${word}`, message: `see ${word}` } });
    assert.equal(receipt.operation, word);
    assert.deepEqual([receipt.targetIds, receipt.error], [{ [`x${marked(word)}`]: marked(word) }, { name: `Not${marked(word)}`, message: `see ${marked(word)}` }]);
    assert.equal(frozen({ operation: `${word} again` }).operation, `${marked(word)} again`);
  }
  for (const word of targetNames) {
    new PlakyClient({ apiKey: word });
    const receipt = frozen({ operation: `x.${word}`, targetIds: { [word]: "7", other: word }, error: { name: word, message: word } });
    assert.deepEqual(Object.keys(receipt.targetIds), [word, "other"]);
    assert.deepEqual([receipt.operation, receipt.targetIds.other, receipt.error], [`x.${marked(word)}`, marked(word), { name: marked(word), message: marked(word) }]);
  }
  for (const word of errorNames) {
    new PlakyClient({ apiKey: word });
    const receipt = frozen({ operation: `x.${word}`, targetIds: { [word]: word }, error: { name: word, message: `${word}: failed` } });
    assert.equal(receipt.error.name, word);
    assert.deepEqual([receipt.operation, receipt.targetIds, receipt.error.message], [`x.${marked(word)}`, { [marked(word)]: marked(word) }, `${marked(word)}: failed`]);
  }
  // An error name the SDK does not write is text like any other.
  const unknown = opaqueKey("ErrorName");
  new PlakyClient({ apiKey: unknown });
  assert.equal(frozen({ error: { name: unknown, message: "m" } }).error.name, MARKER);
});

test("an API error keeps its own problem and violation names and its family when a key equals one, and redacts every value", async () => {
  const problem = async (key, route) => {
    const error = await new PlakyClient({ apiKey: key, serverURL }).request({ method: "GET", path: route }).then(() => assert.fail("resolved"), (caught) => caught);
    assert.ok(error instanceof PlakyApiError, key);
    return error.problem;
  };
  for (const key of ["violations", "fieldName", "validation", "instance", opaqueKey("problem")]) {
    assert.deepEqual(await problem(key, "/violations"), {
      family: "validation", status: 400, message: "INVALID_ARGUMENT", code: 1, label: "INVALID_ARGUMENT",
      violations: [{ fieldName: MARKER, message: `bad ${MARKER}` }],
    }, key);
    assert.deepEqual(await problem(key, "/problem"), {
      family: "rfc7807", status: 404, message: `No route for ${MARKER}`, title: MARKER, detail: `No route for ${MARKER}`,
      instance: `/keys/${MARKER}`, type: MARKER,
    }, key);
  }
});

test("a batch reports the error that stopped it by name when a key equals that name, and redacts its message", async () => {
  for (const [name, status] of [["PlakyRateLimitError", 429], ["PlakyValidationError", 400]]) {
    const client = new PlakyClient({ apiKey: name, maxRetries: 0, fetch: async (url, init) => init.method === "GET"
      ? Response.json({ id: Number(new URL(url).pathname.split("/").at(-1)), title: "Entity" })
      : Response.json({ message: `${name} was rejected`, status }, { status }) });
    const error = await sdk.bulkUpdateItems(client, { space: 1, board: 2, updates: [{ itemId: 3, body: { n: 1 } }], throwOnError: true })
      .then(() => assert.fail("resolved"), (caught) => caught);
    assert.ok(error instanceof sdk.PlakyPartialMutationError, name);
    assert.deepEqual([error.receipts[0].error, error.receipts[0].attempted], [{ name, message: `${MARKER} was rejected` }, true], name);
  }
});
