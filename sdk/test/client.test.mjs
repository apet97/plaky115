import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { inspect } from "node:util";
import { runInNewContext } from "node:vm";
import { PlakyClient, PlakyDecodeError, PlakyPartialMutationError, PlakyUnexpectedStatusError, PlakyResponseContractError, PlakyTimeoutError, SpaceId, bulkUpdateItems, normalizeOverrideSubscriptionsPlan, redact, redactRecord } from "../esm/index.js";

beforeEach(() => {
  globalThis.fetch = async (url) => {
    const u = url.toString();
    if (u.includes("/spaces/123/boards/456/items")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Item A" }], hasMore: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({ data: [{ id: 123, title: "Ops" }], hasMore: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.endsWith("/users/me")) {
      return new Response(JSON.stringify({ id: 1, email: "me@example.com" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
});

test("client.spaces.list returns paged data", async () => {
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  const page = await client.spaces.list({ page: 1, pageSize: 10 });
  assert.deepEqual(page.data?.[0]?.title, "Ops");
});

test("typed paged resources fail closed on malformed success roots", async () => {
  for (const body of [
    {},
    { data: null, hasMore: false },
    { data: [], hasMore: null },
    { data: [], hasMore: true },
    [],
  ]) {
    globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
    const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
    await assert.rejects(client.spaces.list(), PlakyResponseContractError);
  }
});

test("client.spaces.list serializes expand array query values", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = new URL(url.toString());
    return new Response(JSON.stringify({ data: [], hasMore: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  await client.spaces.list({ expand: ["board"], pageSize: 100 });

  assert.deepEqual(captured.searchParams.getAll("expand"), ["board"]);
  assert.equal(captured.searchParams.get("pageSize"), "100");
});

test("client.users.list serializes email filters as repeated query values", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = new URL(url.toString());
    return new Response(JSON.stringify({ data: [], hasMore: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  await client.users.list({ emails: ["a@example.com", "b@example.com"], status: "ACTIVE", type: "MEMBER" });

  assert.deepEqual(captured.searchParams.getAll("emails"), ["a@example.com", "b@example.com"]);
  assert.equal(captured.searchParams.get("status"), "ACTIVE");
  assert.equal(captured.searchParams.get("type"), "MEMBER");
});

test("client.items.list forwards expanded query coverage", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = new URL(url.toString());
    return new Response(JSON.stringify({ data: [], hasMore: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  await client.items.list({
    spaceId: 123,
    boardId: 456,
    boardViewId: 789,
    parentId: 111,
    subitemsBehaviour: "INCLUDE",
    expand: ["fields"],
  });

  assert.equal(captured.searchParams.get("boardViewId"), "789");
  assert.equal(captured.searchParams.get("parentId"), "111");
  assert.equal(captured.searchParams.get("subitemsBehaviour"), "INCLUDE");
  assert.deepEqual(captured.searchParams.getAll("expand"), ["fields"]);
});

test("client.items.list flows path params into URL", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = url.toString();
    return new Response(JSON.stringify({ data: [{ id: 1 }], hasMore: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  await client.items.list({ spaceId: 123, boardId: 456 });
  assert.match(captured, /\/spaces\/123\/boards\/456\/items/);
});

test("resource methods preserve exact int64 IDs and reject lossy IDs before fetch", async () => {
  const captured = [];
  globalThis.fetch = async (url) => {
    captured.push(url.toString());
    return new Response(JSON.stringify({ id: "9223372036854775807" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  await client.spaces.get(SpaceId("9223372036854775807"));
  assert.match(captured[0], /\/spaces\/9223372036854775807$/);

  for (const id of ["9223372036854775808", "01", "-9223372036854775808", -1, 9_007_199_254_740_992]) {
    await assert.rejects(client.spaces.get(SpaceId(id)), /ID|IDs/);
  }
  assert.equal(captured.length, 1);
});

test("read methods apply per-request header overrides", async () => {
  let headers;
  globalThis.fetch = async (_url, init) => {
    headers = new Headers(init.headers);
    return new Response(JSON.stringify({ id: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = new PlakyClient({
    apiKey: "test-api-key",
    serverURL: "https://example.test",
    headers: { "X-Trace": "client" },
  });
  await client.spaces.get(1, { headers: { "X-Trace": "request", "X-Once": "1" } });

  assert.equal(headers.get("x-trace"), "request");
  assert.equal(headers.get("x-once"), "1");
});

test("read methods apply per-request timeout overrides", async () => {
  const client = new PlakyClient({
    apiKey: "test-api-key",
    serverURL: "https://example.test",
    timeoutMs: 30_000,
    fetch: async (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
  });

  await assert.rejects(client.spaces.get(1, { timeoutMs: 1 }), (err) => err instanceof PlakyTimeoutError);
});

test("client.users.me hits /users/me", async () => {
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  const me = await client.users.me();
  assert.equal(me.email, "me@example.com");
});

test("withOptions returns new instance preserving apiKey by default", () => {
  const c1 = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://a" });
  const c2 = c1.withOptions({ serverURL: "https://b" });
  assert.equal(c1.options.serverURL, "https://a");
  assert.equal(c2.options.serverURL, "https://b");
  assert.equal(c2.options.apiKey(), "test-api-key");
  assert.equal(c2.options.apiKey, c1.options.apiKey);
});

test("constructor throws without apiKey", () => {
  assert.throws(() => new PlakyClient({ apiKey: "" }), /apiKey is required/);
  assert.throws(() => new PlakyClient({ apiKey: " \t\n" }), /apiKey is required/);
});

test("constructor rejects malformed or unsafe server URLs", () => {
  for (const serverURL of [
    "/relative",
    "not a URL",
    "ftp://example.test/api",
    "https:///missing-host",
    "https://user:pass@example.test/api",
    "https://example.test/api?token=value",
    "https://example.test/api#fragment",
    "http://example.test/api",
  ]) {
    assert.throws(() => new PlakyClient({ apiKey: "test-api-key", serverURL }), /serverURL/);
  }
});

test("constructor permits literal loopback HTTP only", () => {
  for (const serverURL of ["http://localhost:3000", "http://127.0.0.42:3000", "http://[::1]:3000"]) {
    assert.doesNotThrow(() => new PlakyClient({ apiKey: "test-api-key", serverURL }));
  }
});

test("constructor normalizes trailing slashes and preserves valid custom base paths", () => {
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test/proxy/plaky///" });
  assert.equal(client.options.serverURL, "https://example.test/proxy/plaky");
});

test("constructor rejects negative or NaN timeoutMs/maxRetries", () => {
  assert.throws(() => new PlakyClient({ apiKey: "test-api-key", timeoutMs: -1 }), /timeoutMs must be a non-negative number/);
  assert.throws(() => new PlakyClient({ apiKey: "test-api-key", timeoutMs: Number.NaN }), /timeoutMs must be a non-negative number/);
  assert.throws(() => new PlakyClient({ apiKey: "test-api-key", maxRetries: -2 }), /maxRetries must be a non-negative number/);
  assert.throws(() => new PlakyClient({ apiKey: "test-api-key", maxRetries: Number.NaN }), /maxRetries must be a non-negative number/);
  assert.throws(() => new PlakyClient({ apiKey: "test-api-key", maxRetries: Number.POSITIVE_INFINITY }), /maxRetries must be a non-negative number/);
  assert.throws(() => new PlakyClient({ apiKey: "test-api-key", timeoutMs: Number.POSITIVE_INFINITY }), /timeoutMs must be a non-negative number/);
  assert.throws(() => new PlakyClient({ apiKey: "test-api-key", maxRetries: 1.5 }), /maxRetries must be a non-negative integer/);
});

test("constructor accepts maxRetries:0 and large finite timeouts within the timer bound", () => {
  const client = new PlakyClient({ apiKey: "test-api-key", maxRetries: 0, timeoutMs: 3_600_000.5 });
  assert.equal(client.options.maxRetries, 0);
  assert.equal(client.options.timeoutMs, 3_600_000.5);
  assert.throws(
    () => new PlakyClient({ apiKey: "test-api-key", timeoutMs: 2_147_483_648 }),
    /timeoutMs must be a non-negative number no greater than 2147483647 milliseconds/,
  );
});

test("redact handles API-key-shaped tokens with separators", () => {
  const token = "plk_" + "TEST_SECRET-ABC123";
  assert.equal(redact(`echo ${token}`), "echo [REDACTED_PLAKY_API_KEY]");
});

test("redactRecord deep-redacts nested keys and tolerates non-serializable top-level input", () => {
  const token = "plk_" + "TEST_SECRET-ABC123";
  const cleaned = redactRecord({ auth: `Bearer ${token}`, nested: { note: token } });
  assert.equal(cleaned.auth, "Bearer [REDACTED_PLAKY_API_KEY]");
  assert.equal(cleaned.nested.note, "[REDACTED_PLAKY_API_KEY]");
  assert.equal(redactRecord(undefined), undefined);
  const fn = () => token;
  assert.equal(redactRecord(fn), fn);
});

test("client.items.create returns dry-run plan when dryRun:true", async () => {
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  const plan = await client.items.create({
    spaceId: 1,
    boardId: 2,
    body: { title: "hi" },
    dryRun: true,
  });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.operation, "createItem");
  assert.deepEqual(plan.payload.body, { title: "hi" });
});

test("paginated iterator walks all pages", async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n++;
    if (n === 1) return new Response(JSON.stringify({ data: [{ id: 1 }, { id: 2 }], hasMore: true }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ data: [{ id: 3 }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  const ids = [];
  for await (const s of client.spaces.iterate({ pageSize: 2 })) ids.push(s.id);
  assert.deepEqual(ids, [1, 2, 3]);
});

test("listAll resolves into an array", async () => {
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://example.test" });
  const all = await client.spaces.listAll();
  assert.ok(Array.isArray(all));
});

const scope = { spaceId: 1, boardId: 2, itemId: 3 };
const largestId = "9223372036854775807";

test("move and subscription writes plan locally and dispatch once with exact integer tokens", async () => {
  const calls = [];
  const client = new PlakyClient({
    apiKey: "test-api-key",
    fetch: async (url, init) => {
      calls.push([new URL(url).pathname, init.method, init.body, init.headers.get("idempotency-key")]);
      return new Response(init.method === "PATCH" ? '{"id":9223372036854775807}' : "ignored");
    },
  });
  const move = { ...scope, body: { itemGroupId: largestId } };
  const override = { ...scope, body: { userIds: [1, largestId], teamIds: [] } };
  for (const [method, params, operation] of [
    ["moveToGroup", move, "moveItemToGroup"],
    ["overrideSubscriptions", override, "overrideSubscriptions"],
  ]) {
    const plan = await client.items[method]({ ...params, dryRun: true });
    assert.equal(plan.operation, operation);
    assert.deepEqual(plan.targetIds, { spaceId: "1", boardId: "2", itemId: "3" });
    assert.equal(plan.writeCount, 1);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await client.items.moveToGroup({ ...move, idempotencyKey: "move" }), { id: largestId });
  assert.equal(await client.items.overrideSubscriptions(override, { idempotencyKey: "override" }), undefined);
  const path = "/v1/public/spaces/1/boards/2/items/3";
  assert.deepEqual(calls, [
    [path + "/group", "PATCH", '{"itemGroupId":9223372036854775807}', "move"],
    [path + "/subscriptions", "PUT", '{"userIds":[1,9223372036854775807],"teamIds":[]}', "override"],
  ]);
});

test("subscription GET validates its envelope and optional arrays", async () => {
  const cases = [
    [{}, true], [{ users: [{ id: 8 }], teams: [] }, true],
    [null, false], [[], false], [{ users: null }, false], [{ teams: {} }, false],
    [{ users: [null] }, false], [{ teams: [5] }, false],
  ];
  for (const [response, valid] of cases) {
    const client = new PlakyClient({ apiKey: "test-api-key", fetch: async (url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(new URL(url).pathname, "/v1/public/spaces/1/boards/2/items/3/subscriptions");
      assert.equal(init.body, undefined);
      return Response.json(response);
    } });
    const result = client.items.getSubscriptions(scope);
    if (valid) assert.deepEqual(await result, response);
    else await assert.rejects(result, PlakyResponseContractError);
  }
});

test("schema body integers are unquoted and open field maps retain strings at every depth", async () => {
  const wire = [];
  const client = new PlakyClient({ apiKey: "test-api-key", fetch: async (url, init) => {
    wire.push(init.body);
    return Response.json({ id: 1 }, { status: url.endsWith("/items") ? 201 : 200 });
  } });
  const fields = { parentId: largestId, nested: { userIds: [largestId] }, text: '"}, "id": 11' };
  await client.items.create({ ...scope, body: { parentId: largestId, groupId: "0", subscribedUserIds: [], subscribedTeamIds: [largestId], fields } });
  await client.items.create({ ...scope, body: {} });
  await client.items.updateFields({ ...scope, body: fields });
  for (const method of ["create", "update"]) {
    await client.comments[method]({ ...scope, itemCommentId: 4, body: { text: "hi", repliesToId: largestId } });
  }
  const fieldsJson = JSON.stringify(fields);
  assert.deepEqual(wire, [
    '{"parentId":9223372036854775807,"groupId":0,"subscribedUserIds":[],"subscribedTeamIds":[9223372036854775807],"fields":' + fieldsJson + '}',
    "{}", fieldsJson,
    '{"text":"hi","repliesToId":9223372036854775807}', '{"text":"hi","repliesToId":9223372036854775807}',
  ]);
});

test("query and body ID validation rejects malformed scalar and array values before fetch", async () => {
  let calls = 0;
  const client = new PlakyClient({ apiKey: "test-api-key", fetch: async (url) => {
    calls++;
    assert.equal(new URL(url).searchParams.get("parentId"), largestId);
    assert.equal(new URL(url).searchParams.get("boardViewId"), largestId);
    return Response.json({ data: [], hasMore: false });
  } });
  for (const bad of ["00", "-1", "1e2", "9223372036854775808", 2 ** 53, -1, 0.5, null, ["1"]]) {
    for (const key of ["parentId", "boardViewId"]) await assert.rejects(client.items.list({ ...scope, [key]: bad }));
    for (const key of ["parentId", "groupId"]) await assert.rejects(client.items.create({ ...scope, body: { [key]: bad } }));
    for (const key of ["subscribedUserIds", "subscribedTeamIds"]) {
      await assert.rejects(client.items.create({ ...scope, dryRun: true, body: { [key]: [bad] } }));
    }
    await assert.rejects(client.items.moveToGroup({ ...scope, body: { itemGroupId: bad } }));
    for (const key of ["userIds", "teamIds"]) {
      await assert.rejects(client.items.overrideSubscriptions({ ...scope, body: { userIds: [], teamIds: [], [key]: [bad] } }), /^(Type|Range)Error: body\.(user|team)Ids/);
    }
    await assert.rejects(client.comments.create({ ...scope, body: { text: "hi", repliesToId: bad } }));
  }
  await assert.rejects(client.items.overrideSubscriptions({ ...scope, body: { userIds: "1", teamIds: [] } }), /body\.userIds must be an array/);
  assert.equal(calls, 0);
  await client.items.list({ ...scope, parentId: largestId, boardViewId: largestId });
  assert.equal(calls, 1);
});

test("typed object resources reject empty, null, array, and scalar success responses", async () => {
  for (const raw of ["", "null", "[]", "42"]) {
    const c = new PlakyClient({ apiKey: "test-api-key", fetch: async (url, init) =>
      new Response(raw, { status: init.method === "POST" && !url.endsWith("/comments") ? 201 : 200 }) });
    const group = { ...scope, itemGroupId: 4, body: { title: "g", ranking: "m", color: "#abcdef" } };
    const comment = { ...scope, itemCommentId: 5, body: { text: "hi" } };
    const file = { ...scope, itemFileId: 6, body: { name: "a" } };
    for (const result of [
      c.items.get(scope), c.items.moveToGroup({ ...scope, body: { itemGroupId: 4 } }), c.items.getSubscriptions(scope),
      c.items.create({ ...scope, body: {} }), c.items.updateFields({ ...scope, body: {} }),
      c.items.updateField({ ...scope, itemFieldKey: "x", body: { value: "y" } }),
      c.spaces.get(1), c.boards.get(scope), c.users.me(), c.teams.get(1),
      c.itemGroups.get(group), c.itemGroups.create(group), c.itemGroups.update(group),
      c.itemFiles.get(file), c.itemFiles.getDownload(file), c.itemFiles.update(file),
      c.itemFiles.upload({ ...scope, file: new Blob(["x"]) }),
      c.comments.create(comment), c.comments.update(comment), c.reactions.replace({ ...comment, body: { reactions: [] } }),
    ]) await assert.rejects(result, PlakyResponseContractError);
  }
});

test("keyed move and override requests remain single-attempt on retryable status codes", async () => {
  const attempts = [];
  for (const status of [429, 503]) {
    const c = new PlakyClient({ apiKey: "test-api-key", maxRetries: 2, fetch: async (_url, init) => {
      attempts.push(init.method);
      return new Response("{}", { status, headers: { "retry-after": "0" } });
    } });
    await assert.rejects(c.items.moveToGroup({ ...scope, body: { itemGroupId: 0 }, idempotencyKey: "move" }));
    await assert.rejects(c.items.overrideSubscriptions({ ...scope, body: { userIds: [], teamIds: [] }, idempotencyKey: "override" }));
  }
  assert.deepEqual(attempts, ["PATCH", "PUT", "PATCH", "PUT"]);
});

test("request overrides cannot replace the client transport or credentials", async () => {
  const events = [];
  const client = new PlakyClient({
    apiKey: "configured",
    serverURL: "https://configured.test",
    fetch: async (url, init) => {
      events.push([new URL(url).origin, init.headers.get("x-api-key"), init.headers.get("x-trace")]);
      return Response.json({ id: 1 });
    },
    interceptors: { request(context) { events.push("interceptor"); return context; } },
  });
  await client.users.me({
    apiKey: "override", serverURL: "https://override.test", fetch: assert.fail,
    interceptors: { request: assert.fail }, rateLimitSink: { observe: assert.fail },
    headers: { "X-Api-Key": "override", "X-Trace": "allowed" },
    onBeforeDispatch() { events.push("dispatch"); },
  });
  assert.deepEqual(events, ["interceptor", "dispatch", ["https://configured.test", "configured", "allowed"]]);
});

test("created objects require a canonical ID and carry reconciliation metadata on failure", async () => {
  const group = { ...scope, body: { title: "g", ranking: "m", color: "#abcdef" } };
  for (const [status, create] of [
    [201, c => c.items.create({ ...scope, body: {} })],
    [200, c => c.comments.create({ ...scope, body: { text: "hello" } })],
    [201, c => c.itemGroups.create(group)],
    [201, c => c.itemFiles.upload({ ...scope, file: new Blob(["x"]) })],
  ]) {
    for (const body of ["{}", '{"id":"01"}', '{"id":9223372036854775808}', '{"id":1.00000000000000001}', "null"]) {
      let calls = 0;
      const c = new PlakyClient({ apiKey: "fixture", fetch: async () => {
        calls++;
        return new Response(body, { status, headers: { "request-id": "reconcile" } });
      } });
      await assert.rejects(create(c), error => error instanceof PlakyResponseContractError &&
        error.status === status && error.requestId === "reconcile");
      assert.equal(calls, 1);
    }
  }
});

test("field path segments and user filters are validated before dispatch", async () => {
  let calls = 0;
  const c = new PlakyClient({ apiKey: "fixture", fetch: async () => { calls++; return Response.json({}); } });
  for (const itemFieldKey of ["", ".", ".."]) {
    await assert.rejects(c.items.updateField({ ...scope, itemFieldKey, body: { value: 1 } }), RangeError);
  }
  for (const query of [{ status: "active" }, { type: "UNKNOWN" }, { emails: ["one@test", "one@test"] }]) {
    await assert.rejects(c.users.list(query), RangeError);
  }
  assert.equal(calls, 0);
});

test("unexpected success statuses preserve the request ID for writes and fail decoding on reads", async () => {
  const c = new PlakyClient({ apiKey: "fixture", fetch: async () =>
    new Response("{}", { status: 202, headers: { "request-id": "request-42" } }) });
  await assert.rejects(c.items.overrideSubscriptions({ ...scope, body: { userIds: [], teamIds: [] } }), error =>
    error instanceof PlakyUnexpectedStatusError && error.status === 202 && error.requestId === "request-42");
  await assert.rejects(c.users.me(), error =>
    error instanceof PlakyDecodeError && error.status === 202 && error.requestId === "request-42");
  assert.deepEqual(await c.request({ method: "GET", path: "/", expectedStatuses: [200, 202] }), {});
});

test("explicitly undefined optional inputs are omitted from the query, body and headers", async () => {
  const wire = [];
  const c = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test", fetch: async (url, init) => {
    const { pathname, search } = new URL(url);
    wire.push([init.method, search, init.body ?? null, new Headers(init.headers).get("idempotency-key")]);
    if (init.method === "GET") return Response.json({ data: [], hasMore: false });
    return Response.json({ id: 1 }, { status: /\/(items|item-groups)$/.test(pathname) ? 201 : 200 });
  } });
  const u = undefined;
  await c.items.list({ spaceId: 1, boardId: 2, page: u, pageSize: u, parentId: u, boardViewId: u, subitemsBehaviour: u, expand: u });
  await c.boards.list({ spaceId: 1, page: u, pageSize: u });
  await c.teams.list({ page: u, pageSize: u });
  await c.items.create({ ...scope, idempotencyKey: u, dryRun: u, body: {
    title: "t", groupTitle: u, groupId: u, parentId: u, subscribedUserIds: u, subscribedTeamIds: u, fields: u,
  } });
  await c.items.overrideSubscriptions({ ...scope, idempotencyKey: u, dryRun: u, body: { userIds: [], teamIds: [] } });
  await c.items.updateFields({ ...scope, idempotencyKey: u, dryRun: u, body: { untouched: u, cleared: null } });
  await c.comments.create({ ...scope, idempotencyKey: u, body: { text: "hi", repliesToId: u } });
  await c.itemGroups.create({ ...scope, idempotencyKey: u, body: { title: "g", color: "#abcdef", ranking: u } });
  await c.itemFiles.update({ ...scope, itemFileId: 4, idempotencyKey: u, body: { name: "a.txt", description: u } });
  assert.deepEqual(wire, [
    ["GET", "", null, null], ["GET", "", null, null], ["GET", "", null, null],
    ["POST", "", '{"title":"t"}', null],
    ["PUT", "", '{"userIds":[],"teamIds":[]}', null],
    ["PATCH", "", '{"cleared":null}', null],
    ["POST", "", '{"text":"hi"}', null],
    ["POST", "", '{"title":"g","color":"#abcdef"}', null],
    ["PUT", "", '{"name":"a.txt"}', null],
  ]);
});

function countingClient() {
  const seen = { fetch: [], interceptor: 0, dispatch: 0 };
  const client = new PlakyClient({
    apiKey: "fixture",
    fetch: async (_url, init) => {
      seen.fetch.push([init.method, init.body ?? null]);
      return Response.json({ id: 1 }, { status: init.method === "POST" ? 201 : 200 });
    },
    interceptors: { request(context) { seen.interceptor++; return context; } },
  });
  return { client, seen, options: { onBeforeDispatch() { seen.dispatch++; } } };
}

test("updateField refuses a body that would reach the API without value", async () => {
  const { client, seen, options } = countingClient();
  const field = { ...scope, itemFieldKey: "status-1" };
  const incomplete = [
    undefined, null, "text", '{"value":1}', 7, [], [{ value: 1 }], {}, { value: undefined }, { valeu: "typo" },
    { value() {} }, { value: Symbol("s") }, Object.create({ value: 1 }), { value: { toJSON() { return undefined; } } },
    { value: 1, toJSON() { return {}; } }, new URLSearchParams("value=1"),
  ];
  for (const [index, body] of incomplete.entries()) {
    // An object whose own state JSON cannot see is refused for that reason first; neither message lets it through.
    const opaque = body instanceof URLSearchParams || (body !== null && typeof body === "object" && Object.getPrototypeOf(body)?.value === 1);
    await assert.rejects(client.items.updateField({ ...field, body }, options), error =>
      error instanceof TypeError && (opaque ? error.message.startsWith("Request body contains an object with no JSON form")
        : error.message === "body.value is required; pass { value: null } to clear the field"),
    `incomplete body ${index}`);
  }
  // A Blob has no JSON form at all, so it is refused as binary data and not as an empty object.
  await assert.rejects(client.items.updateField({ ...field, body: new Blob(['{"value":1}']) }, options), binaryRefused);
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });

  const sent = [
    [{ value: null }, '{"value":null}'], [{ value: 0 }, '{"value":0}'], [{ value: false }, '{"value":false}'],
    [{ value: "" }, '{"value":""}'], [{ value: [] }, '{"value":[]}'], [{ value: {} }, '{"value":{}}'],
    [{ value: { start: "2026-01-01", end: null } }, '{"value":{"start":"2026-01-01","end":null}}'],
    [{ value: " Done ", note: 1 }, '{"value":" Done ","note":1}'],
    [{ toJSON() { return { value: "x" }; } }, '{"value":"x"}'],
  ];
  for (const [body] of sent) assert.deepEqual(await client.items.updateField({ ...field, body }, options), { id: 1 });
  assert.deepEqual(seen.fetch, sent.map(([, wire]) => ["PATCH", wire]));
  assert.equal(seen.dispatch, sent.length);
});

test("overrideSubscriptions refuses a body without both arrays, in the plan and in the request", async () => {
  const { client, seen, options } = countingClient();
  const incomplete = [
    [{}, "userIds"], [{ teamIds: [] }, "userIds"], [{ userIds: undefined, teamIds: [4] }, "userIds"],
    [{ userIds: [] }, "teamIds"], [{ userIds: [7], teamIds: undefined }, "teamIds"],
  ];
  for (const [body, missing] of incomplete) {
    const refused = error => error instanceof TypeError &&
      error.message === `body.${missing} is required; pass an empty array to remove every subscribed ${missing === "userIds" ? "user" : "team"}`;
    assert.throws(() => normalizeOverrideSubscriptionsPlan({ ...scope, body }), refused);
    await assert.rejects(client.items.overrideSubscriptions({ ...scope, body, dryRun: true }, options), refused);
    await assert.rejects(client.items.overrideSubscriptions({ ...scope, body }, options), refused);
  }
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });

  const clear = { ...scope, body: { userIds: [], teamIds: [] } };
  assert.deepEqual((await client.items.overrideSubscriptions({ ...clear, dryRun: true })).payload.body, clear.body);
  assert.equal(await client.items.overrideSubscriptions(clear, options), undefined);
  assert.deepEqual(seen, { fetch: [["PUT", '{"userIds":[],"teamIds":[]}']], interceptor: 1, dispatch: 1 });
});

const refusedNumber = error => error instanceof TypeError &&
  error.message === "Request body contains NaN or Infinity, which JSON sends as null; pass null to clear a value";

test("a JSON body with a non-finite number is refused before any request", async () => {
  const { client, seen, options } = countingClient();
  const field = { ...scope, itemFieldKey: "number-1" };
  const values = [NaN, Infinity, -Infinity, { start: NaN }, [1, [Infinity]], new Number(NaN), { toJSON() { return -Infinity; } }];
  for (const value of values) {
    await assert.rejects(client.items.updateField({ ...field, body: { value } }, options), refusedNumber);
    for (const dryRun of [true, false]) {
      await assert.rejects(client.items.updateFields({ ...scope, dryRun, body: { Estimate: value } }, options), refusedNumber);
      await assert.rejects(client.items.create({ ...scope, dryRun, body: { title: "t", fields: { Estimate: value } } }, options), refusedNumber);
    }
    await assert.rejects(client.items.create({ ...scope, body: { title: value } }, options), refusedNumber);
    await assert.rejects(client.request({ method: "POST", path: "/v1/public/echo", body: { nested: [value] } }, options), refusedNumber);
  }
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });
});

test("a body nested too deeply to check for non-finite numbers is refused before any request", async () => {
  const { client, seen, options } = countingClient();
  let value = 1;
  for (let depth = 0; depth < 20_000; depth++) value = depth % 2 ? [value] : { a: value };
  await assert.rejects(client.items.updateField({ ...scope, itemFieldKey: "f", body: { value } }, options), RangeError);
  await assert.rejects(client.request({ method: "POST", path: "/v1/public/echo", body: { value } }, options), RangeError);
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });
});

test("finite numbers and exact ID strings reach the wire byte for byte", async () => {
  const { client, seen, options } = countingClient();
  const sent = [
    [-0, "0"], [0, "0"], [Number.MAX_SAFE_INTEGER, "9007199254740991"], [Number.MIN_SAFE_INTEGER, "-9007199254740991"],
    [2 ** 53, "9007199254740992"], [1e21, "1e+21"], [Number.MAX_VALUE, "1.7976931348623157e+308"], [Number.MIN_VALUE, "5e-324"],
    [0.1 + 0.2, "0.30000000000000004"], [largestId, `"${largestId}"`], [null, "null"],
    [{ users: [{ id: largestId }, { id: 7 }], note: "NaN and Infinity as text", at: new Date(0) },
      `{"users":[{"id":"${largestId}"},{"id":7}],"note":"NaN and Infinity as text","at":"1970-01-01T00:00:00.000Z"}`],
  ];
  for (const [value] of sent) {
    await client.items.updateField({ ...scope, itemFieldKey: "f", body: { value } }, options);
    await client.items.updateFields({ ...scope, body: { Field: value } }, options);
  }
  assert.deepEqual(seen.fetch, sent.flatMap(([, token]) => [["PATCH", `{"value":${token}}`], ["PATCH", `{"Field":${token}}`]]));
  await client.items.create({ ...scope, body: { title: "t", groupId: largestId, fields: { Estimate: -0 } } }, options);
  assert.deepEqual(seen.fetch.at(-1), ["POST", `{"title":"t","groupId":${largestId},"fields":{"Estimate":0}}`]);
  // A whole body that is raw JSON has no properties, whatever operation it is for.
  await client.request({ method: "POST", path: "/v1/public/echo", operationId: "createItem", body: JSON.rawJSON("1.50") }, options);
  assert.deepEqual(seen.fetch.at(-1), ["POST", "1.50"]);
});

test("bulkUpdateItems reports a non-finite number as failed and unattempted and keeps the completed prefix", async () => {
  const writes = [];
  let dispatches = 0;
  const client = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test", fetch: async (url, init) => {
    const { pathname } = new URL(url);
    if (init.method !== "GET") writes.push([pathname, init.body]);
    return Response.json({ id: Number(pathname.split("/").findLast((part) => /^\d+$/.test(part))) });
  }, interceptors: { request(context) { if (context.init.method !== "GET") dispatches++; return context; } } });
  const updates = [{ itemId: 11, body: { Estimate: 1 } }, { itemId: 12, body: { Estimate: NaN } }, { itemId: 13, body: { Estimate: 3 } }];
  const shape = receipts => receipts.map(receipt =>
    [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.phase, receipt.targetIds.itemId, receipt.error?.name]);

  const stopped = await bulkUpdateItems(client, { space: 1, board: 2, updates, throwOnError: true }).then(assert.fail, error => error);
  assert.ok(stopped instanceof PlakyPartialMutationError, String(stopped));
  assert.equal(stopped.failedIndex, 1);
  assert.ok(refusedNumber(stopped.cause), String(stopped.cause));
  assert.deepEqual(shape(stopped.receipts), [
    ["completed", true, false, "completed", "11", undefined],
    ["failed", false, false, "preflight", "12", "TypeError"],
    ["planned", false, false, "preflight", "13", undefined],
  ]);
  assert.deepEqual(writes, [["/v1/public/spaces/1/boards/2/items/11/fields", '{"Estimate":1}']]);
  assert.equal(dispatches, 1);

  const continued = await bulkUpdateItems(client, { space: 1, board: 2, updates });
  assert.deepEqual(shape(continued).map(([status, attempted]) => [status, attempted]), [["completed", true], ["failed", false], ["completed", true]]);
  assert.equal(writes.length, 3);
  const preview = await bulkUpdateItems(client, { space: 1, board: 2, updates, dryRun: true });
  assert.deepEqual(shape(preview).map(([status, attempted]) => [status, attempted]), [["planned", false], ["failed", false], ["planned", false]]);
  assert.equal(writes.length, 3);
});

const refusedAs = found => error => error instanceof TypeError &&
  error.message === `Request body contains ${found}, which JSON sends as null; pass null to clear a value`;
const silentNulls = () => [
  [new Date(NaN), "an invalid Date"],
  [{ start: new Date(NaN), end: new Date(0) }, "an invalid Date"],
  [[new Date(0), new Date(NaN)], "an invalid Date"],
  [[1, undefined, 3], "undefined in an array"],
  [Object.assign([], { 0: 1, 2: 3 }), "undefined in an array"],
  [{ labels: [[undefined]] }, "undefined in an array"],
  [[{ toJSON() { return undefined; } }], "undefined in an array"],
  [[() => 1], "a function in an array"],
  [[Symbol("label")], "a symbol in an array"],
];

test("a value JSON would silently send as null is refused before any request", async () => {
  const { client, seen, options } = countingClient();
  assert.ok(silentNulls().some(([value]) => Array.isArray(value) && value.length === 3 && !(1 in value)), "sparse array");
  for (const [value, found] of silentNulls()) {
    const refused = refusedAs(found);
    await assert.rejects(client.items.updateField({ ...scope, itemFieldKey: "date-1", body: { value } }, options), refused, found);
    for (const dryRun of [true, false]) {
      await assert.rejects(client.items.updateFields({ ...scope, dryRun, body: { Due: value } }, options), refused, found);
      await assert.rejects(client.items.create({ ...scope, dryRun, body: { title: "t", fields: { Due: value } } }, options), refused, found);
    }
    await assert.rejects(client.request({ method: "POST", path: "/v1/public/echo", body: { nested: { value } } }, options), refused, found);
  }
  await assert.rejects(client.request({ method: "POST", path: "/v1/public/echo", body: [1, undefined] }, options), refusedAs("undefined in an array"));
  await assert.rejects(client.request({ method: "POST", path: "/v1/public/echo", body: new Date(NaN) }, options), refusedAs("an invalid Date"));
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });
});

test("null, valid dates and omitted object properties reach the wire byte for byte", async () => {
  const { client, seen, options } = countingClient();
  const sent = [
    [null, "null"], [[null], "[null]"], [{ start: null }, '{"start":null}'], [[[null], { end: null }], '[[null],{"end":null}]'],
    [new Date(0), '"1970-01-01T00:00:00.000Z"'], [[new Date(86_400_000)], '["1970-01-02T00:00:00.000Z"]'],
    [{ toJSON() { return null; } }, "null"], [[{ toJSON() { return null; } }], "[null]"],
    [{ keep: 1, dropped: undefined, call: () => 1, mark: Symbol("s") }, '{"keep":1}'],
    [[{ dropped: undefined }, []], "[{},[]]"],
  ];
  for (const [value] of sent) {
    await client.items.updateField({ ...scope, itemFieldKey: "f", body: { value } }, options);
    await client.items.updateFields({ ...scope, body: { Field: value } }, options);
  }
  assert.deepEqual(seen.fetch, sent.flatMap(([, token]) => [["PATCH", `{"value":${token}}`], ["PATCH", `{"Field":${token}}`]]));
  assert.deepEqual((await client.items.updateFields({ ...scope, dryRun: true, body: { Due: new Date(0), Tags: [null] } }, options)).payload.body,
    { Due: "1970-01-01T00:00:00.000Z", Tags: [null] });
  await client.items.updateFields({ ...scope, body: { Kept: 1, Dropped: undefined } }, options);
  assert.deepEqual(seen.fetch.at(-1), ["PATCH", '{"Kept":1}']);
});

test("bulkUpdateItems reports a silent null as failed and unattempted and keeps the completed prefix", async () => {
  for (const [value, found] of silentNulls()) {
    const writes = [];
    const client = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test", fetch: async (url, init) => {
      const { pathname } = new URL(url);
      if (init.method !== "GET") writes.push([pathname, init.body]);
      return Response.json({ id: Number(pathname.split("/").findLast((part) => /^\d+$/.test(part))) });
    } });
    const updates = [{ itemId: 11, body: { Estimate: 1 } }, { itemId: 12, body: { Due: value } }, { itemId: 13, body: { Estimate: 3 } }];
    const shape = receipts => receipts.map(receipt =>
      [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.phase, receipt.targetIds.itemId, receipt.error?.name]);

    const stopped = await bulkUpdateItems(client, { space: 1, board: 2, updates, throwOnError: true }).then(assert.fail, error => error);
    assert.ok(stopped instanceof PlakyPartialMutationError, `${found}: ${stopped}`);
    assert.equal(stopped.failedIndex, 1);
    assert.ok(refusedAs(found)(stopped.cause), String(stopped.cause));
    assert.deepEqual(shape(stopped.receipts), [
      ["completed", true, false, "completed", "11", undefined],
      ["failed", false, false, "preflight", "12", "TypeError"],
      ["planned", false, false, "preflight", "13", undefined],
    ], found);
    assert.deepEqual(writes, [["/v1/public/spaces/1/boards/2/items/11/fields", '{"Estimate":1}']], found);

    const preview = await bulkUpdateItems(client, { space: 1, board: 2, updates, dryRun: true });
    assert.deepEqual(shape(preview).map(([status, attempted]) => [status, attempted]), [["planned", false], ["failed", false], ["planned", false]], found);
    assert.equal(writes.length, 1, found);
  }
});

const loneSurrogates = ["a\ud800b", "\udc00", "tail \ud83d", "\ude00 head", "\u{1f600}\ud83d\u{1f600}"];
const unpaired = what => error => error instanceof TypeError &&
  error.message === `Request ${what} an unpaired surrogate, which is not well-formed Unicode`;
const unpairedString = unpaired("body contains a string with");
const unpairedName = unpaired("body contains a property name with");
const badFileName = error => error.name === "UploadValidationError" && error.code === "invalid-filename" &&
  error.message === "fileName must be well-formed Unicode; it contains an unpaired surrogate.";

test("a JSON body string or property name with an unpaired surrogate is refused before any request", async () => {
  const { client, seen, options } = countingClient();
  const group = { spaceId: 1, boardId: 2, body: { color: "#112233", ranking: "a" } };
  const echo = { method: "POST", path: "/v1/public/echo" };
  for (const text of loneSurrogates) {
    assert.equal(text.isWellFormed(), false);
    const strings = [
      () => client.items.updateField({ ...scope, itemFieldKey: "text-1", body: { value: text } }, options),
      () => client.items.updateField({ ...scope, itemFieldKey: "text-1", body: { value: { nested: [text] } } }, options),
      () => client.items.updateFields({ ...scope, body: { Notes: text } }, options),
      () => client.items.updateFields({ ...scope, dryRun: true, body: { Notes: text } }, options),
      () => client.items.create({ ...scope, body: { title: text } }, options),
      () => client.items.create({ ...scope, dryRun: true, body: { title: text } }, options),
      () => client.items.create({ ...scope, body: { title: "t", fields: { Notes: [text] } } }, options),
      () => client.itemGroups.create({ ...group, body: { ...group.body, title: text } }, options),
      () => client.itemGroups.update({ ...group, itemGroupId: 4, body: { ...group.body, title: text } }, options),
      () => client.comments.create({ ...scope, body: { text } }, options),
      () => client.comments.update({ ...scope, itemCommentId: 5, body: { text } }, options),
      () => client.itemFiles.update({ ...scope, itemFileId: 6, body: { name: "a.txt", description: text } }, options),
      () => client.request({ ...echo, body: [text] }, options),
      () => client.request({ ...echo, body: { value: new String(text) } }, options),
      () => client.request({ ...echo, operationId: "createItemComment", body: { text } }, options),
    ];
    for (const [index, run] of strings.entries()) await assert.rejects(async () => run(), unpairedString, `string ${index}`);
    const names = [
      () => client.items.updateField({ ...scope, itemFieldKey: "text-1", body: { value: { [text]: 1 } } }, options),
      () => client.items.updateFields({ ...scope, body: { [text]: 1 } }, options),
      () => client.items.updateFields({ ...scope, dryRun: true, body: { [text]: null } }, options),
      () => client.items.create({ ...scope, body: { title: "t", fields: { [text]: "x" } } }, options),
      () => client.items.create({ ...scope, dryRun: true, body: { title: "t", fields: { [text]: "x" } } }, options),
      () => client.request({ ...echo, body: { nested: [{ [text]: false }] } }, options),
      () => client.request({ ...echo, operationId: "createItemComment", body: { text: "hi", [text]: 1 } }, options),
    ];
    for (const [index, run] of names.entries()) await assert.rejects(async () => run(), unpairedName, `name ${index}`);
    // The body is checked as JSON when it is copied, before the file-name rules read the copy.
    await assert.rejects(client.itemFiles.update({ ...scope, itemFileId: 6, body: { name: `${text}.txt` } }, options), unpairedString);
  }
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });
});

test("an unpaired surrogate in a path, query, raw string body or upload file name is refused before any request", async () => {
  const { client, seen, options } = countingClient();
  for (const text of loneSurrogates) {
    await assert.rejects(client.request({ method: "GET", path: `/v1/public/${text}` }, options), unpaired("path contains"));
    for (const query of [{ emails: [text] }, { email: text }, { [text]: "x" }, { emails: ["a@example.test", text] }]) {
      await assert.rejects(client.request({ method: "GET", path: "/v1/public/users", query }, options),
        unpaired("query contains a name or value with"));
    }
    await assert.rejects(async () => client.users.list({ emails: [text] }, options), unpaired("query contains a name or value with"));
    await assert.rejects(client.request({ method: "POST", path: "/v1/public/echo", body: `{"t":"${text}"}` }, options),
      unpaired("body is a string with"));
    await assert.rejects(client.itemFiles.upload({ ...scope, file: new Blob(["x"]), fileName: `${text}.txt` }, options), badFileName);
    // The File constructor has already replaced the surrogate with U+FFFD, so the SDK never sees it.
    assert.equal(new File(["x"], `${text}.txt`).name.isWellFormed(), true);
    await assert.rejects(client.items.updateField({ ...scope, itemFieldKey: text, body: { value: 1 } }, options), unpaired("path contains"));
    // A header value was already refused by the platform: Headers rejects it without echoing it.
    await assert.rejects(client.items.updateFields({ ...scope, body: { F: 1 } }, { ...options, idempotencyKey: text }),
      error => error instanceof TypeError && !error.message.includes(text));
  }
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });
});

test("well-formed strings, astral characters, U+FFFD and control characters reach the wire byte for byte", async () => {
  const { client, seen, options } = countingClient();
  const sent = [
    ["\u{1f600}", '"\u{1f600}"'], ["😀", '"\u{1f600}"'], ["a�b", '"a�b"'], ["\u0000\u001f\n\t\"\\", '"\\u0000\\u001f\\n\\t\\"\\\\"'],
    ["  \u007f", '"  \u007f"'], ["", '""'], [new String("\u{1f600}"), '"\u{1f600}"'],
    [{ "\u{1f600}�": ["\u{10ffff}"] }, '{"\u{1f600}�":["\u{10ffff}"]}'],
  ];
  for (const [value] of sent) {
    await client.items.updateField({ ...scope, itemFieldKey: "f", body: { value } }, options);
    await client.items.updateFields({ ...scope, body: { Field: value } }, options);
  }
  assert.deepEqual(seen.fetch, sent.flatMap(([, token]) => [["PATCH", `{"value":${token}}`], ["PATCH", `{"Field":${token}}`]]));
  await client.items.updateFields({ ...scope, body: { Kept: 1, ["a\ud800b"]: undefined } }, options);
  assert.deepEqual(seen.fetch.at(-1), ["PATCH", '{"Kept":1}']);

  const urls = [];
  const reader = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test",
    fetch: async (url, init) => { urls.push([String(url), init.body]); return Response.json({ id: 1 }, { status: init.method === "POST" ? 201 : 200 }); } });
  await reader.request({ method: "GET", path: "/v1/public/\u{1f600}", query: { "n�": "\u{1f600} �" } });
  await reader.request({ method: "POST", path: "/v1/public/echo", body: '{"t":"\u{1f600}�"}', expectedStatuses: [201] });
  await reader.itemFiles.upload({ ...scope, file: new Blob(["x"]), fileName: "\u{1f600}�.txt" });
  assert.equal(urls[0][0], "https://example.test/v1/public/%F0%9F%98%80?n%EF%BF%BD=%F0%9F%98%80+%EF%BF%BD");
  assert.equal(urls[1][1], '{"t":"\u{1f600}�"}');
  assert.equal(urls[2][1].get("file").name, "\u{1f600}�.txt");
});

test("bulkUpdateItems reports an unpaired surrogate as failed and unattempted and keeps the completed prefix", async () => {
  for (const [body, refused] of [[{ Notes: "a\ud800b" }, unpairedString], [{ ["a\ud800b"]: 1 }, unpairedName]]) {
    const writes = [];
    const client = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test", fetch: async (url, init) => {
      const { pathname } = new URL(url);
      if (init.method !== "GET") writes.push([pathname, init.body]);
      return Response.json({ id: Number(pathname.split("/").findLast((part) => /^\d+$/.test(part))) });
    } });
    const updates = [{ itemId: 11, body: { Estimate: 1 } }, { itemId: 12, body }, { itemId: 13, body: { Estimate: 3 } }];
    const shape = receipts => receipts.map(receipt =>
      [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.phase, receipt.targetIds.itemId, receipt.error?.name]);

    const stopped = await bulkUpdateItems(client, { space: 1, board: 2, updates, throwOnError: true }).then(assert.fail, error => error);
    assert.ok(stopped instanceof PlakyPartialMutationError, String(stopped));
    assert.equal(stopped.failedIndex, 1);
    assert.ok(refused(stopped.cause), String(stopped.cause));
    assert.deepEqual(shape(stopped.receipts), [
      ["completed", true, false, "completed", "11", undefined],
      ["failed", false, false, "preflight", "12", "TypeError"],
      ["planned", false, false, "preflight", "13", undefined],
    ]);
    assert.ok(refused(new TypeError(stopped.receipts[1].error.message)));
    assert.deepEqual(writes, [["/v1/public/spaces/1/boards/2/items/11/fields", '{"Estimate":1}']]);

    const preview = await bulkUpdateItems(client, { space: 1, board: 2, updates, dryRun: true });
    assert.deepEqual(shape(preview).map(([status, attempted]) => [status, attempted]), [["planned", false], ["failed", false], ["planned", false]]);
    assert.equal(writes.length, 1);
  }
});

// Answers `first` the first time it is read and `later` every time after.
const flips = (first, later) => { let reads = 0; return () => (reads++ === 0 ? first : later); };

test("a guard judges the one serialization that is sent, whatever a getter or toJSON answers the next time", async () => {
  const { client, seen, options } = countingClient();
  const getter = (name, first, later, rest = {}) => Object.defineProperty({ ...rest }, name, { enumerable: true, get: flips(first, later) });
  const group = { spaceId: 1, boardId: 2 };
  const sent = [
    [() => client.items.updateField({ ...scope, itemFieldKey: "f", body: getter("value", "first", undefined) }, options), '{"value":"first"}'],
    [() => client.items.updateField({ ...scope, itemFieldKey: "f", body: { toJSON: flips({ value: 1 }, {}) } }, options), '{"value":1}'],
    [() => client.items.updateField({ ...scope, itemFieldKey: "f", body: { value: { toJSON: flips("kept", undefined) } } }, options), '{"value":"kept"}'],
    [() => client.itemGroups.create({ ...group, body: getter("title", "Title", undefined, { color: "#112233" }) }, options), '{"color":"#112233","title":"Title"}'],
    [() => client.itemGroups.update({ ...group, itemGroupId: 4, body: getter("ranking", "a", undefined, { title: "T", color: "#112233" }) }, options),
      '{"title":"T","color":"#112233","ranking":"a"}'],
    [() => client.comments.create({ ...scope, body: getter("text", "hello", undefined) }, options), '{"text":"hello"}'],
    [() => client.comments.update({ ...scope, itemCommentId: 5, body: getter("text", "hello", "") }, options), '{"text":"hello"}'],
    [() => client.itemFiles.update({ ...scope, itemFileId: 6, body: getter("name", "a.txt", "../a.txt") }, options), '{"name":"a.txt"}'],
    [() => client.items.overrideSubscriptions({ ...scope, body: getter("userIds", [1], undefined, { teamIds: [2] }) }, options), '{"teamIds":[2],"userIds":[1]}'],
  ];
  for (const [index, [run, wire]] of sent.entries()) {
    // The fixture answers every POST with 201 and a comment is created with 200; only the request matters here.
    await run().catch(error => { if (!(error instanceof PlakyUnexpectedStatusError)) throw error; });
    assert.equal(seen.fetch.at(-1)[1], wire, `call ${index}`);
  }
  const writes = seen.fetch.length;
  assert.equal(writes, sent.length);

  const refused = [
    [() => client.items.overrideSubscriptions({ ...scope, body: { userIds: [1], teamIds: [2], toJSON: () => ({}) } }, options), /body\.userIds is required/],
    [() => client.items.overrideSubscriptions({ ...scope, dryRun: true, body: { userIds: [1], teamIds: [2], toJSON: () => ({ userIds: [1] }) } }, options),
      /body\.teamIds is required/],
    [() => client.items.create({ ...group, body: { title: "t", toJSON: () => ({ title: "t", groupId: 1, groupTitle: "G" }) } }, options), /cannot both be provided/],
    [() => client.itemGroups.create({ ...group, body: { title: "T", color: "#112233", toJSON: () => ({ color: "#112233" }) } }, options), /body\.title must be/],
    [() => client.comments.create({ ...scope, body: { text: "hello", toJSON: () => ({}) } }, options), /body\.text must be/],
    [() => client.itemFiles.update({ ...scope, itemFileId: 6, body: { name: "a.txt", toJSON: () => ({ name: "../a.txt" }) } }, options), /fileName/],
    [() => client.items.updateFields({ ...scope, body: { toJSON: () => undefined } }, options), /body must be a plain object/],
  ];
  for (const [index, [run, message]] of refused.entries()) {
    await assert.rejects(run(), error => (error instanceof TypeError || error.name === "UploadValidationError") && message.test(error.message), `refusal ${index}`);
  }
  assert.equal(seen.fetch.length, writes);
  assert.equal(seen.dispatch, writes);
});

const binaryRefused = error => error instanceof TypeError &&
  error.message === "Request body contains binary data (an ArrayBuffer, a typed array, a Buffer, a Blob or a File), which JSON cannot carry";

test("binary data is refused as a JSON body, at the root and nested, before any request", async () => {
  const { client, seen, options } = countingClient();
  const binaries = [
    new Uint8Array([1, 2, 3]), Buffer.from([1, 2, 3]), new Uint8Array(4).buffer, new Float64Array(2), new DataView(new ArrayBuffer(2)),
    Buffer.alloc(0), new Uint8Array(0), new SharedArrayBuffer(2),
    // JSON.stringify writes {} for a Blob or a File, whatever it holds.
    new Blob(["bytes"]), new File(["bytes"], "a.txt", { type: "text/plain" }), new Blob([]),
  ];
  const echo = { method: "POST", path: "/v1/public/echo" };
  for (const [index, binary] of binaries.entries()) {
    const nested = [
      () => client.request({ ...echo, body: { file: binary } }, options),
      () => client.request({ ...echo, body: [[binary]] }, options),
      () => client.request({ ...echo, operationId: "createItem", body: { title: "t", fields: { Attachment: binary } } }, options),
      () => client.items.updateField({ ...scope, itemFieldKey: "f", body: { value: binary } }, options),
      () => client.items.updateFields({ ...scope, body: { Attachment: { bytes: binary } } }, options),
      () => client.items.updateFields({ ...scope, dryRun: true, body: { Attachment: binary } }, options),
      () => client.items.create({ ...scope, body: { title: "t", fields: { Attachment: binary } } }, options),
      () => client.comments.create({ ...scope, body: { text: "t", extra: binary } }, options),
    ];
    for (const [call, run] of nested.entries()) await assert.rejects(run(), binaryRefused, `binary ${index} nested call ${call}`);
    // An ArrayBuffer at the root is a fetch body of its own and is sent as bytes, as before; a view or a Buffer was encoded as JSON.
    if (ArrayBuffer.isView(binary)) {
      await assert.rejects(client.request({ ...echo, body: binary }, options), binaryRefused, `binary ${index} at the root`);
      await assert.rejects(client.request({ ...echo, operationId: "createItem", body: binary }, options), binaryRefused, `binary ${index} at an ID-field root`);
    }
  }
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });
  const writes = [];
  const resolving = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test", fetch: async (url, init) => {
    const { pathname } = new URL(url);
    if (init.method !== "GET") writes.push(pathname);
    return Response.json({ id: Number(pathname.split("/").findLast((part) => /^\d+$/.test(part))) });
  } });
  const bulk = await bulkUpdateItems(resolving, { space: 1, board: 2, updates: [{ itemId: 3, body: { Attachment: Buffer.from("x") } }] });
  assert.deepEqual([bulk[0].status, bulk[0].attempted, binaryRefused(new TypeError(bulk[0].error.message))], ["failed", false, true]);
  assert.deepEqual(writes, []);

  // A value that only looks like a serialized Buffer is ordinary JSON, and an upload still carries its bytes.
  await client.items.updateFields({ ...scope, body: { Shape: { type: "Buffer", data: [1, 2, 3] } } }, options);
  assert.deepEqual(seen.fetch.at(-1), ["PATCH", '{"Shape":{"type":"Buffer","data":[1,2,3]}}']);
  await client.request({ ...echo, body: new Uint8Array([7, 8]).buffer, expectedStatuses: [201] }, options);
  assert.deepEqual([...new Uint8Array(seen.fetch.at(-1)[1])], [7, 8]);
  // That ArrayBuffer is a raw body, not a JSON one: no JSON content type goes out with it.
  const contentTypes = [];
  const raw = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test", fetch: async (_url, init) => {
    contentTypes.push(new Headers(init.headers).get("content-type"));
    return Response.json({ id: 1 });
  } });
  await raw.request({ ...echo, body: new Uint8Array([7, 8]).buffer });
  await raw.request({ ...echo, body: { a: 1 } });
  // A Blob as the whole body is a raw body too.
  await raw.request({ ...echo, body: new Blob(["raw"]) });
  assert.deepEqual(contentTypes, [null, "application/json", null]);
  await client.request({ ...echo, body: new Blob(["raw"]), expectedStatuses: [201] }, options);
  assert.equal(await seen.fetch.at(-1)[1].text(), "raw");
  await client.itemFiles.upload({ ...scope, file: new Blob([new Uint8Array([1, 2, 3])]), fileName: "bytes.bin" }, options);
  assert.deepEqual([...new Uint8Array(await seen.fetch.at(-1)[1].get("file").arrayBuffer())], [1, 2, 3]);
});

test("an object JSON would send as {} whatever it holds is refused before any request", async () => {
  const { client, seen, options } = countingClient();
  class Sealed { #amount = 5; get amount() { return this.#amount; } }
  const values = [
    new Map([["a", 1]]), new Set(["1f44d"]), new WeakMap(), new WeakSet(), /a/, new Error("lost"), Promise.resolve(1),
    new URLSearchParams("a=1"), new FormData(), new ReadableStream(), new Headers({ a: "1" }), new Sealed(), [1][Symbol.iterator](),
  ];
  const refused = /^TypeError: Request body contains an object with no JSON form/;
  for (const [index, value] of values.entries()) {
    for (const [call, run] of [
      () => client.items.updateField({ ...scope, itemFieldKey: "f", body: { value } }, options),
      () => client.items.updateFields({ ...scope, body: { f: value } }, options),
      () => client.items.updateFields({ ...scope, body: { f: [{ deep: value }] } }, options),
      () => client.items.updateFields({ ...scope, dryRun: true, body: { f: value } }, options),
      () => client.items.create({ ...scope, body: { title: "t", fields: { f: value } } }, options),
      () => client.comments.create({ ...scope, body: { text: "t", extra: value } }, options),
      () => client.reactions.replace({ ...scope, itemCommentId: 4, body: { reactions: value } }, options),
      () => client.request({ method: "POST", path: "/v1/public/echo", body: { f: value } }, options),
      () => client.request({ method: "POST", path: "/v1/public/echo", operationId: "createItem", body: { f: value } }, options),
    ].entries()) await assert.rejects(run(), refused, `value ${index} call ${call}`);
  }
  // The body itself, for an operation whose ID fields are written one property at a time.
  for (const body of [new Map([["title", "t"]]), new Set(), new Error("lost"), new Sealed()]) {
    await assert.rejects(client.request({ method: "POST", path: "/v1/public/echo", operationId: "createItem", body }, options), refused);
  }
  // An unhandled rejection would fail the run, so the stored Promise above must stay an ordinary resolved one.
  assert.deepEqual(seen, { fetch: [], interceptor: 0, dispatch: 0 });

  // What JSON does carry is sent as before: plain objects of any realm, empty ones too, a class instance with
  // enumerable properties, anything with toJSON, and boxed primitives.
  class Money { constructor() { this.amount = 5; } }
  class Coded { toJSON() { return { code: 1 }; } }
  for (const [value, text] of [
    [{}, "{}"], [Object.create(null), "{}"], [runInNewContext("({})"), "{}"], [runInNewContext("[]"), "[]"], [new Money(), '{"amount":5}'],
    [new Coded(), '{"code":1}'], [new Date(0), '"1970-01-01T00:00:00.000Z"'], [new URL("https://a.test/"), '"https://a.test/"'],
    [Object("text"), '"text"'], [Object(""), '""'], [Object(5), "5"], [Object(false), "false"], [[], "[]"],
  ]) {
    await client.items.updateFields({ ...scope, body: { f: value } }, options);
    assert.deepEqual(seen.fetch.at(-1), ["PATCH", `{"f":${text}}`], text);
  }
});

test("a header HTTP cannot carry is refused before dispatch, by name only, wherever it comes from", async () => {
  const secret = "header-value-that-must-not-be-quoted";
  for (const bad of ["\u0001", "\b", "\v", "\f", "\u001b", "\u001f", "\u007f", "\0", "\n", "\r\n", "\u0100"]) {
    const value = `${secret}a${bad}b`;
    const inner = (run) => (message) => { assert.ok(!message.includes(secret), `${run}: ${JSON.stringify(message)}`); return true; };
    for (const [name, make] of Object.entries({
      "client headers": (o) => [new PlakyClient({ ...o, headers: { "X-Team": value } }), {}],
      "client header pairs": (o) => [new PlakyClient({ ...o, headers: () => [["X-Team", value]][Symbol.iterator]() }), {}],
      "call headers": (o) => [new PlakyClient(o), { headers: { "X-Team": value } }],
      "user agent": (o) => [new PlakyClient({ ...o, userAgent: value }), {}],
      "interceptor Headers": (o) => [new PlakyClient({ ...o, interceptors: { request: ({ url, init }) => {
        if (/[\0\n\u0100]/.test(bad)) return { url, init: { ...init, headers: { "X-Team": value } } };
        init.headers.set("X-Team", value);
        return { url, init };
      } } }), {}],
      "interceptor object": (o) => [new PlakyClient({ ...o, interceptors: { request: ({ url, init }) => ({ url, init: { ...init, headers: { "X-Team": value } } }) } }), {}],
      "interceptor iterator": (o) => [new PlakyClient({ ...o, interceptors: { request: ({ url, init }) => ({ url, init: { ...init, headers: [["X-Team", value]][Symbol.iterator]() } }) } }), {}],
    })) {
      let fetched = 0;
      let dispatched = 0;
      const [client, call] = make({ apiKey: "fixture", serverURL: "https://example.test", fetch: async () => { fetched++; return Response.json({ id: 3 }); } });
      const where = `${name} ${JSON.stringify(bad)}`;
      await assert.rejects(client.items.updateFields({ ...scope, body: { f: 1 } }, { ...call, onBeforeDispatch: () => { dispatched++; } }), (error) => {
        assert.ok(error instanceof TypeError, `${where}: ${error}`);
        assert.ok(inner(where)(inspect(error, { depth: 6 })));
        return true;
      });
      assert.deepEqual([fetched, dispatched], [0, 0], where);
    }
  }
  // Tab and Latin-1 are legal in a header value and stay as they were, and every header of a read-once source arrives.
  const sent = [];
  const client = new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test",
    fetch: async (_url, init) => { sent.push(new Headers(init.headers)); return Response.json({ id: 3 }); },
    interceptors: { request: ({ url, init }) => ({ url, init: { ...init, headers: [...init.headers, ["X-Team", "a\tb\u00e9"], ["X-More", "1"]][Symbol.iterator]() } }) } });
  await client.items.updateFields({ ...scope, body: { f: 1 } });
  assert.deepEqual([sent[0].get("x-team"), sent[0].get("x-more"), sent[0].get("x-api-key")], ["a\tb\u00e9", "1", "fixture"]);
});

test("headers that are no headers are refused without a quote, and what is judged is what is sent", async () => {
  const secret = "header-value-that-must-not-be-quoted";
  const places = {
    "client": headers => [{ headers }, {}],
    "provider": headers => [{ headers: () => headers }, {}],
    "call": headers => [{}, { headers }],
    "interceptor": headers => [{ interceptors: { request: ({ url, init }) => ({ url, init: { ...init, headers } }) } }, {}],
  };
  const run = async (place, headers) => {
    const seen = { dispatched: 0, sent: [] };
    const [client, call] = places[place](headers);
    const error = await new PlakyClient({ apiKey: "fixture", serverURL: "https://example.test", ...client,
      fetch: async (_url, init) => { seen.sent.push(new Headers(init.headers)); return Response.json({ id: 3 }); } })
      .items.updateFields({ ...scope, body: { f: 1 } }, { ...call, onBeforeDispatch: () => { seen.dispatched++; } })
      .then(() => undefined, caught => caught);
    return { ...seen, error };
  };
  for (const place of Object.keys(places)) {
    // An array-like is no list: the platform refuses one, and reading it by length would send a header named undefined.
    for (const headers of [secret, 5, true, [secret], ["ab"], [{ length: 2 }], [{ 0: "x-team", length: 2 }], [{ 0: "x-team", 1: secret, length: 2 }], [["x-team"]], [["x-team", secret, "c"]], { [Symbol("s")]: secret },
      { "x-team": Symbol(secret) }, { "x-team": { toString() { throw new Error(secret); } } }, new Error(secret), Object.defineProperty({}, Symbol("s"), { value: secret })]) {
      if (place === "call" && typeof headers !== "object") continue;
      const { dispatched, sent, error } = await run(place, headers);
      const where = `${place} ${String(inspect(headers))}`;
      assert.equal(String(error), "TypeError: Request headers contain a name or a value that HTTP cannot carry", where);
      assert.equal(error.cause, undefined, where);
      assert.deepEqual([dispatched, sent.length], [0, 0], where);
    }
    if (place === "interceptor") {
      assert.match(String((await run(place, { "Idempotency-Key": " " })).error), /^TypeError: idempotencyKey must be printable ASCII/);
      assert.equal((await run(place, { "Idempotency-Key": "" })).sent[0]?.get("idempotency-key"), "");
    }
    // A getter could answer a check with one value and fetch with another.
    for (const name of ["x-team", "idempotency-key"]) {
      let reads = 0;
      const { sent, error } = await run(place, { get [name]() { return reads++ === 0 ? "first" : "a\u0001b"; }, "x-more": "1" });
      assert.deepEqual([error, reads, sent[0]?.get(name), sent[0]?.get("x-more")], [undefined, 1, "first", "1"], `${place} ${name}`);
      for (const list of [false, true]) {
        let texts = 0;
        const value = { toString: () => texts++ === 0 ? "first" : "a\u0001b" };
        const text = await run(place, list ? [[name, value]] : { [name]: value });
        assert.deepEqual([text.error, texts, text.sent[0]?.get(name)], [undefined, 1, "first"], `${place} ${name} ${list}`);
      }
    }
    // Every own property is a header that was given, whether it is enumerable or not.
    const hidden = Object.defineProperty({ "x-more": "1" }, "x-team", { value: "2" });
    for (const headers of [hidden, new Proxy(hidden, {}), Object.assign(Object.create(null), { "x-more": "1", "x-team": "2" })]) {
      const { sent, error } = await run(place, headers);
      assert.deepEqual([error, sent[0]?.get("x-team"), sent[0]?.get("x-more")], [undefined, "2", "1"], place);
    }
    // An idempotency key is judged whatever it was given in. Clients do not agree on the bytes of these.
    for (const key of ["caf\u00e9", "a\tb", "a\u0080b", "a\u007fb"]) {
      for (const headers of [new Headers({ "Idempotency-Key": key }), new Map([["Idempotency-Key", key]]), { "Idempotency-Key": key }, [["idempotency-key", key]]]) {
        const { dispatched, sent, error } = await run(place, headers);
        const where = `${place} ${JSON.stringify(key)} ${headers.constructor.name}`;
        assert.match(String(error), /^TypeError: idempotencyKey must be printable ASCII/, where);
        assert.ok(!inspect(error).includes(key), where);
        assert.deepEqual([dispatched, sent.length], [0, 0], where);
      }
    }
    // A Headers has taken the spaces off already, and an empty value in one counts as in any other source.
    const taken = await run(place, new Headers({ "Idempotency-Key": " a ", "X-Team": "a\tb\u00e9" }));
    assert.deepEqual([taken.error, taken.sent[0]?.get("idempotency-key"), taken.sent[0]?.get("x-team")], [undefined, "a", "a\tb\u00e9"], place);
    const empty = await run(place, new Headers({ "Idempotency-Key": "", "X-Team": "1" }));
    assert.deepEqual([empty.error, empty.sent[0]?.get("idempotency-key"), empty.sent[0]?.get("x-team")], [undefined, place === "interceptor" ? "" : null, "1"], place);
    // A Headers is read once as well, and fetch is given what was judged and not the caller's own.
    let passes = 0;
    class Shifting extends Headers {
      *[Symbol.iterator]() { yield ["x-team", passes++ === 0 ? "first" : "a\u0001b"]; }
      entries() { return this[Symbol.iterator](); }
      forEach(visit) { for (const [name, value] of this) visit(value, name, this); }
      get() { return "a\u0001b"; }
    }
    const given = new Shifting();
    const once = await run(place, given);
    assert.deepEqual([once.error, passes, once.sent[0]?.get("x-team")], [undefined, 1, "first"], place);
    // HTTP drops the spaces around a value, so a key that has them would not be sent as given.
    for (const headers of [{ "Idempotency-Key": " a" }, { "idempotency-key": "a " }, [["IDEMPOTENCY-KEY", "a "]], new Map([["Idempotency-Key", " a"]])]) {
      const { dispatched, sent, error } = await run(place, headers);
      assert.match(String(error), /^TypeError: idempotencyKey must be printable ASCII/, place);
      assert.deepEqual([dispatched, sent.length], [0, 0], place);
    }
  }
});
