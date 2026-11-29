// A method that returns a promise reports every refusal as a rejection, so `.catch` and
// `await` in a try block both see it. The methods are enumerated from the objects themselves.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "../esm/index.js";
import * as chunks from "../esm/runtime/chunks.js";
import * as http from "../esm/runtime/http.js";
import * as pagination from "../esm/runtime/pagination.js";
import * as retries from "../esm/runtime/retries.js";

const { PlakyClient } = sdk;
const isAsync = fn => ["AsyncFunction", "AsyncGeneratorFunction"].includes(fn.constructor.name);
const isClass = fn => /^class\b/.test(Function.prototype.toString.call(fn));
const isThenable = value => value !== null && typeof value === "object" && typeof value.then === "function";
const isAsyncIterator = value => value !== null && typeof value === "object" && typeof value[Symbol.asyncIterator] === "function";

function fixture() {
  let fetches = 0;
  const client = new PlakyClient({
    apiKey: "rejections-fixture-key",
    fetch: async () => { fetches++; return Response.json({ id: 1, data: [], hasMore: false }); },
  });
  return { client, fetches: () => fetches };
}

function publicMethods(client) {
  const owners = [["client", client], ...Object.entries(client).filter(([, value]) => (value?.constructor?.name ?? "").endsWith("Resource"))];
  return owners.flatMap(([owner, object]) => Object.getOwnPropertyNames(Object.getPrototypeOf(object))
    .filter(name => name !== "constructor" && typeof object[name] === "function")
    .map(name => ({ label: `${owner}.${name}`, name, object })));
}

async function settle(result) {
  if (isAsyncIterator(result) && !isThenable(result)) result = result.next();
  return Promise.resolve(result).then(value => ({ value }), error => ({ error }));
}

const invalidIds = { spaceId: -1, boardId: -1, itemId: -1, itemGroupId: -1, itemFileId: -1, itemCommentId: -1, teamId: -1, body: {} };

test("every client and resource method that returns a promise is an async function", () => {
  const { client } = fixture();
  const methods = publicMethods(client);
  assert.equal(new Set(methods.map(method => method.object)).size, 10, "the client and its nine resources");
  const notAsync = methods.filter(method => !isAsync(method.object[method.name]));
  // These return a value at once: a client, an options object, or an iterator whose reads are promises.
  assert.deepEqual([...new Set(notAsync.map(method => method.name))].sort(), ["iterate", "requestOptions", "withOptions"]);
  for (const { label, name, object } of notAsync) {
    const result = name === "iterate" ? object.iterate({ spaceId: 1, boardId: 2, itemId: 3 }) : object[name]({});
    assert.equal(isThenable(result), false, label);
  }
});

test("no client or resource method throws synchronously on an invalid ID, missing arguments or unreadable arguments", async () => {
  const { client, fetches } = fixture();
  const unreadable = new Proxy({}, { get() { throw new RangeError("unreadable argument"); } });
  const reached = [];
  for (const { label, name, object } of publicMethods(client)) {
    if (!isAsync(object[name]) && name !== "iterate") continue;
    for (const [kind, args] of [["invalid IDs", [invalidIds]], ["a negative ID", [-1]], ["no arguments", []], ["unreadable", [unreadable, unreadable]]]) {
      // iterate returns its iterator at once, so it reads its own arguments synchronously; the reads it starts are promises.
      if (name === "iterate" && kind !== "invalid IDs") continue;
      const before = fetches();
      let result;
      assert.doesNotThrow(() => { result = object[name](...args); }, `${label} with ${kind}`);
      const outcome = await settle(result);
      if (fetches() > before) reached.push(`${label} with ${kind}`);
      else assert.ok(outcome.error instanceof Error, `${label} with ${kind} neither sent a request nor rejected`);
    }
  }
  // Only a method with no required ID reaches the transport with these inputs.
  assert.deepEqual(reached.map(entry => entry.split(" with ")[0]).filter((entry, index, all) => all.indexOf(entry) === index).sort(), [
    "spaces.iterate", "spaces.list", "spaces.listAll", "teams.iterate", "teams.list", "teams.listAll",
    "users.iterate", "users.list", "users.listAll", "users.me",
  ]);
});

test("an invalid ID reaches a catch handler from every method that takes one", async () => {
  const { client, fetches } = fixture();
  const calls = {
    "spaces.get": () => client.spaces.get(-1),
    "spaces.get by params": () => client.spaces.get({ spaceId: -1 }),
    "boards.get": () => client.boards.get({ spaceId: 1, boardId: -1 }),
    "items.get": () => client.items.get({ spaceId: -1, boardId: 2, itemId: 3 }),
    "items.listSubitems": () => client.items.listSubitems({ spaceId: 1, boardId: 2, itemId: "1.5" }),
    "teams.get": () => client.teams.get("9223372036854775808"),
    "itemGroups.get": () => client.itemGroups.get({ spaceId: 1, boardId: 2, itemGroupId: -1 }),
    "itemGroups.create": () => client.itemGroups.create({ spaceId: -1, boardId: 2, body: { title: "t", color: "#112233" } }),
    "itemGroups.update": () => client.itemGroups.update({ spaceId: 1, boardId: 2, itemGroupId: -1, body: { title: "t", color: "#112233", ranking: "a" } }),
    "itemFiles.get": () => client.itemFiles.get({ spaceId: 1, boardId: 2, itemId: 3, itemFileId: -1 }),
    "itemFiles.update": () => client.itemFiles.update({ spaceId: 1, boardId: 2, itemId: 3, itemFileId: -1, body: { name: "a.txt" } }),
    "request": () => client.request({ method: "GET", path: "/v1/public/a\ud800b" }),
    "requestWithResponse": () => client.requestWithResponse({ method: "GET", path: "/v1/public/a\ud800b" }),
  };
  for (const [label, call] of Object.entries(calls)) {
    let handled;
    let pending;
    assert.doesNotThrow(() => { pending = call().catch(error => { handled = error; }); }, label);
    await pending;
    assert.ok(handled instanceof RangeError || handled instanceof TypeError, `${label}: ${handled}`);
  }
  assert.equal(fetches(), 0);
});

test("every read of an iterator made with an invalid ID rejects, and iterate itself refuses only its own page options", async () => {
  const { client, fetches } = fixture();
  const iterating = publicMethods(client).filter(method => method.name === "iterate");
  assert.ok(iterating.length >= 6, String(iterating.length));
  // With these IDs only a list that needs no ID sends a request.
  const needsNoId = ["spaces.iterate", "teams.iterate", "users.iterate"];
  const reads = {
    next: iterator => iterator.next(),
    firstPage: iterator => iterator.firstPage(),
    toArray: iterator => iterator.toArray(),
    pages: iterator => iterator.pages().next(),
    "for await": async iterator => { for await (const _ of iterator) break; },
  };
  for (const { label, object } of iterating) {
    for (const [read, run] of Object.entries(reads)) {
      const before = fetches();
      let pending;
      assert.doesNotThrow(() => { pending = run(object.iterate(invalidIds)); }, `${label} ${read}`);
      const outcome = await Promise.resolve(pending).then(value => ({ value }), error => ({ error }));
      if (needsNoId.includes(label)) assert.equal(outcome.error, undefined, `${label} ${read}`);
      else assert.ok(outcome.error instanceof RangeError && fetches() === before, `${label} ${read}: ${outcome.error}`);
    }
    // The iterator is returned at once, so its own limit and page size are checked when it is made.
    assert.throws(() => object.iterate({ ...invalidIds, limit: -1 }), RangeError, label);
    // The comment list is not paged and takes no page size.
    if (label !== "comments.iterate") assert.throws(() => object.iterate({ ...invalidIds, pageSize: 0 }), RangeError, label);
  }
});

test("an exported function that returns a promise or an async iterator is async, and none throws synchronously", async () => {
  const { client } = fixture();
  for (const [moduleName, exports] of Object.entries({ index: sdk, chunks, http, pagination, retries })) {
    for (const [name, fn] of Object.entries(exports)) {
      if (typeof fn !== "function" || isClass(fn)) continue;
      for (const args of [[], [client], [client, invalidIds]]) {
        let result;
        try {
          result = fn(...args);
        } catch {
          assert.equal(isAsync(fn), false, `${moduleName}.${name}`);
          continue;
        }
        if (isThenable(result)) assert.ok(isAsync(fn), `${moduleName}.${name} returns a promise but is not an async function`);
        await settle(result);
      }
    }
  }
});
