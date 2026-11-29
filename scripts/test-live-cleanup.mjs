import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attemptMutationOnce,
  cleanupOwnedArtifacts,
  collectPages,
  createArtifactLedger,
  createCleanupCoordinator,
  createMutationAttemptLedger,
  createRunMarker,
  createShutdownCoordinator,
  executeWithCleanup,
  isOwnedArtifact,
  waitForAbsent,
  preflightLiveSweep,
  serializeLiveFailure,
  serializeLiveSummary,
  trackArtifact,
  verifyDeleteOutcome,
} from "./live-workspace-sweep.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const RUN_A = "11111111-1111-4111-8111-111111111111";
const RUN_B = "22222222-2222-4222-8222-222222222222";

test("run marker and ownership predicate are exact to one UUID", () => {
  const markerA = createRunMarker(RUN_A);
  const markerB = createRunMarker(RUN_B);
  assert.equal(markerA, `smoke:plaky115:${RUN_A}:`);
  assert.equal(isOwnedArtifact({ title: `${markerA}item` }, markerA), true);
  assert.equal(isOwnedArtifact({ name: `${markerA}file.txt` }, markerA), true);
  assert.equal(isOwnedArtifact({ content: `${markerA}comment` }, markerA), true);
  assert.equal(isOwnedArtifact({ title: `${markerB}item` }, markerA), false);
  assert.equal(isOwnedArtifact({ title: "smoke:unrelated" }, markerA), false);
  assert.equal(isOwnedArtifact({ title: `prefix ${markerA}item` }, markerA), false);
});

test("collectPages drains pagination to exhaustion in order", async () => {
  const calls = [];
  const records = await collectPages(async (page) => {
    calls.push(page);
    return page === 1
      ? { data: [{ id: 1 }], hasMore: true }
      : { data: [{ id: 2 }], hasMore: false };
  });
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(records.map((entry) => entry.id), [1, 2]);
});

test("collectPages fails closed when a server never terminates pagination", async () => {
  await assert.rejects(
    collectPages(async () => ({ data: [], hasMore: true }), { maxPages: 2 }),
    /exceeded 2 pages/,
  );
});

test("cleanup deletes known children before parents", async () => {
  const marker = createRunMarker(RUN_A);
  const ledger = createArtifactLedger(marker);
  trackArtifact(ledger, "groups", { id: "g", title: `${marker}group`, surface: "sdk", operation: "create" });
  trackArtifact(ledger, "items", { id: "i", title: `${marker}item`, surface: "api", operation: "create" });
  trackArtifact(ledger, "comments", { id: "c", itemId: "i", content: `${marker}comment`, surface: "mcp", operation: "create" });
  trackArtifact(ledger, "files", { id: "f", itemId: "i", name: `${marker}file.txt`, surface: "cli", operation: "upload" });
  const removed = [];
  const adapters = Object.fromEntries(["comments", "files", "items", "groups"].map((family) => [family, {
    list: async () => [],
    remove: async (artifact) => removed.push(`${family}:${artifact.id}`),
  }]));

  const result = await cleanupOwnedArtifacts({ ledger, adapters });

  assert.deepEqual(removed, ["comments:c", "files:f", "items:i", "groups:g"]);
  assert.deepEqual(result.leftovers, { comments: 0, files: 0, items: 0, groups: 0 });
});

test("lost-response discovery removes only this run and preserves a concurrent run", async () => {
  const markerA = createRunMarker(RUN_A);
  const markerB = createRunMarker(RUN_B);
  const ledger = createArtifactLedger(markerA);
  const items = [
    { id: "a", title: `${markerA}lost-response` },
    { id: "b", title: `${markerB}concurrent` },
  ];
  let listCalls = 0;
  const adapters = emptyAdapters();
  adapters.items = {
    list: async () => {
      listCalls++;
      return [...items];
    },
    remove: async (artifact) => items.splice(items.findIndex((item) => item.id === artifact.id), 1),
  };

  const result = await cleanupOwnedArtifacts({ ledger, adapters });

  assert.deepEqual(items, [{ id: "b", title: `${markerB}concurrent` }]);
  assert.equal(result.discovered.items, 1);
  assert.equal(listCalls, 2, "discovery and final rescan must both run");
});

test("cleanup aggregates errors, continues, and fails after final rescan", async () => {
  const marker = createRunMarker(RUN_A);
  const ledger = createArtifactLedger(marker);
  trackArtifact(ledger, "comments", { id: "c", content: `${marker}comment` });
  trackArtifact(ledger, "items", { id: "i", title: `${marker}item` });
  const removed = [];
  const adapters = emptyAdapters();
  adapters.comments = {
    list: async () => [{ id: "c", content: `${marker}comment` }],
    remove: async () => {
      removed.push("comment");
      throw new Error("comment delete failed");
    },
  };
  adapters.items = {
    list: async () => [],
    remove: async () => removed.push("item"),
  };

  await assert.rejects(
    cleanupOwnedArtifacts({ ledger, adapters }),
    (error) => error instanceof AggregateError && error.errors.length >= 2,
  );
  assert.ok(removed.includes("item"), "parent cleanup must continue after a child failure");
});

test("cleanup treats 404 as absent but fails closed on timeouts and other errors", async () => {
  const marker = createRunMarker(RUN_A);
  const absentLedger = createArtifactLedger(marker);
  trackArtifact(absentLedger, "items", { id: "404", title: `${marker}absent` });
  const absentAdapters = emptyAdapters();
  absentAdapters.items.remove = async () => {
    const error = new Error("not found");
    error.status = 404;
    throw error;
  };
  await cleanupOwnedArtifacts({ ledger: absentLedger, adapters: absentAdapters });
  assert.equal(absentLedger.items.length, 0);

  const timeoutLedger = createArtifactLedger(marker);
  trackArtifact(timeoutLedger, "items", { id: "timeout", title: `${marker}timeout` });
  const timeoutAdapters = emptyAdapters();
  timeoutAdapters.items.remove = async () => {
    const error = new Error("request timed out");
    error.name = "AbortError";
    throw error;
  };
  await assert.rejects(cleanupOwnedArtifacts({ ledger: timeoutLedger, adapters: timeoutAdapters }), AggregateError);
});

test("an ambiguous 400 delete succeeds only after exact absence verification", async () => {
  const ambiguous = new Error("ambiguous delete response");
  ambiguous.status = 400;

  await verifyDeleteOutcome(
    async () => { throw ambiguous; },
    async () => true,
  );
  await assert.rejects(
    verifyDeleteOutcome(
      async () => { throw ambiguous; },
      async () => false,
    ),
    (error) => error === ambiguous,
  );

  const timeout = new Error("request timed out");
  timeout.name = "AbortError";
  let verified = false;
  await assert.rejects(
    verifyDeleteOutcome(
      async () => { throw timeout; },
      async () => { verified = true; return true; },
    ),
    (error) => error === timeout,
  );
  assert.equal(verified, false, "non-400 failures must not be converted into success");
});

test("absence verification polls reads without retrying the mutation", async () => {
  let checks = 0;
  const absent = await waitForAbsent(
    async () => ++checks === 3,
    { attempts: 3, delayMs: 0 },
  );
  assert.equal(absent, true);
  assert.equal(checks, 3);

  checks = 0;
  assert.equal(
    await waitForAbsent(async () => { checks++; return false; }, { attempts: 2, delayMs: 0 }),
    false,
  );
  assert.equal(checks, 2);
});

test("cleanup never retries a known mutation during discovery", async () => {
  const marker = createRunMarker(RUN_A);
  const ledger = createArtifactLedger(marker);
  const group = { id: "ambiguous", title: `${marker}group` };
  trackArtifact(ledger, "groups", group);
  let removes = 0;
  const adapters = emptyAdapters();
  adapters.groups = {
    list: async () => [group],
    remove: async () => verifyDeleteOutcome(
      async () => {
        removes++;
        const error = new Error("ambiguous delete response");
        error.status = 400;
        throw error;
      },
      async () => false,
    ),
  };

  await assert.rejects(cleanupOwnedArtifacts({ ledger, adapters }), AggregateError);
  assert.equal(removes, 1, "one exact artifact must receive at most one mutation attempt");
});

test("cleanup never retries a mutation already attempted by the surface sweep", async () => {
  const marker = createRunMarker(RUN_A);
  const ledger = createArtifactLedger(marker);
  const group = { id: "surface-ambiguous", title: `${marker}group` };
  trackArtifact(ledger, "groups", group);
  const attempted = createMutationAttemptLedger();
  let removes = 0;
  const ambiguousRemove = async () => {
    removes++;
    const error = new Error("ambiguous delete response");
    error.status = 400;
    throw error;
  };
  const adapters = emptyAdapters();
  adapters.groups = {
    list: async () => [group],
    remove: ambiguousRemove,
  };

  await assert.rejects(
    executeWithCleanup(
      () => attemptMutationOnce(attempted, "groups", group.id, ambiguousRemove),
      () => cleanupOwnedArtifacts({ ledger, adapters, attempted }),
    ),
    AggregateError,
  );
  assert.equal(removes, 1, "surface and cleanup must share one exact-artifact mutation budget");
});

test("an API timeout still settles cleanup before the run rejects", async () => {
  const events = [];
  const timeout = new Error("private API timeout response body");
  timeout.name = "AbortError";
  await assert.rejects(
    executeWithCleanup(
      async () => { events.push("operation"); throw timeout; },
      async () => { await new Promise((resolve) => setImmediate(resolve)); events.push("cleanup"); },
    ),
    (error) => error === timeout,
  );
  assert.deepEqual(events, ["operation", "cleanup"]);
});

test("fault after create-before-track is recovered across paginated discovery", async () => {
  const marker = createRunMarker(RUN_A);
  const ledger = createArtifactLedger(marker);
  const remote = [{ id: "lost", title: `${marker}created-before-track` }];
  const pages = [[], remote];
  let scan = 0;
  const adapters = emptyAdapters();
  adapters.items.list = async () => {
    scan++;
    return collectPages(async (page) => ({ data: pages[page - 1] ?? [], hasMore: page < pages.length }));
  };
  adapters.items.remove = async (artifact) => remote.splice(remote.findIndex((entry) => entry.id === artifact.id), 1);

  const result = await cleanupOwnedArtifacts({ ledger, adapters });

  assert.equal(scan, 2, "discovery and final rescan must both paginate");
  assert.equal(result.discovered.items, 1);
  assert.deepEqual(remote, []);
});

test("SIGINT and SIGTERM share one cleanup promise and never exit early", async () => {
  let release;
  let cleanupCalls = 0;
  const cleanup = createCleanupCoordinator(async () => {
    cleanupCalls++;
    await new Promise((resolve) => { release = resolve; });
  });
  const exits = [];
  const shutdown = createShutdownCoordinator({ cleanup, exit: (code) => exits.push(code) });

  const sigint = shutdown(130);
  const sigterm = shutdown(143);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cleanupCalls, 1);
  assert.deepEqual(exits, []);
  release();
  await Promise.all([sigint, sigterm]);
  assert.deepEqual(exits, [130]);
});

test("strict preflight rejects missing IDs or builds before a mutation can run", async () => {
  let mutations = 0;
  let buildChecks = 0;
  const checks = {
    sdk: () => { buildChecks++; return true; },
    cli: () => { buildChecks++; return "/tmp/plaky115"; },
    mcp: () => { buildChecks++; return "/tmp/mcp-server.js"; },
  };
  for (const [overrides, pattern] of [
    [{ apiKey: "" }, /API key/],
    [{ spaceId: "" }, /space ID/],
    [{ boardId: "" }, /board ID/],
    [{ spaceId: "01" }, /canonical non-negative int64/],
    [{ boardId: "9223372036854775808" }, /canonical non-negative int64/],
    [{ allowArchive: false }, /ALLOW_ARCHIVE/],
  ]) {
    await assert.rejects(
      preflightLiveSweep({ apiKey: "test-api-key", spaceId: "1", boardId: "2", allowArchive: true, wantSDK: true, wantCLI: true, wantMCP: true, checks, ...overrides }),
      pattern,
    );
  }
  assert.equal(buildChecks, 0);
  assert.equal(mutations, 0);

  for (const [failedBuild, pattern] of [["sdk", /SDK build/], ["cli", /CLI build/], ["mcp", /MCP server build/]]) {
    buildChecks = 0;
    const failingChecks = {
      sdk: () => { buildChecks++; return failedBuild !== "sdk"; },
      cli: () => { buildChecks++; return failedBuild === "cli" ? false : "/tmp/plaky115"; },
      mcp: () => { buildChecks++; return failedBuild === "mcp" ? false : "/tmp/mcp-server.js"; },
    };
    await assert.rejects(
      preflightLiveSweep({ apiKey: "test-api-key", spaceId: "1", boardId: "2", allowArchive: true, wantSDK: true, wantCLI: true, wantMCP: true, checks: failingChecks })
        .then(() => { mutations++; }),
      pattern,
    );
  }
  assert.equal(mutations, 0);
});

test("machine-readable success and failure output drops all privacy sentinels", () => {
  const sentinels = [
    ["plk_", "privacySentinel"].join(""),
    "https://download.example.invalid/private?signature=sentinel",
    "person@example.invalid",
    `${createRunMarker(RUN_A)}private-title`,
    "private comment sentinel",
    "private file content sentinel",
  ];
  const detail = {
    count: 2,
    itemId: 44,
    urlPresent: true,
    email: sentinels[2],
    title: sentinels[3],
    comment: sentinels[4],
    body: sentinels[5],
    url: sentinels[1],
    key: sentinels[0],
  };
  const success = serializeLiveSummary([
    { area: "api", name: "privacy", detail, status: sentinels[4] },
    { area: "api", name: "no-field", detail: {}, status: "SKIP_PREREQUISITE" },
    { area: "mcp", name: "compacted", detail: {}, status: "SKIP_UNSUPPORTED" },
  ], 0);
  const failure = serializeLiveFailure(new Error(sentinels.join(" ")));
  for (const output of [success, failure]) {
    assert.doesNotThrow(() => JSON.parse(output));
    for (const sentinel of sentinels) assert.equal(output.includes(sentinel), false);
  }
  assert.deepEqual(JSON.parse(success), {
    status: "ok",
    operations: [
      { surface: "api", operation: "privacy", status: "ok", count: 2, itemId: 44, urlPresent: true },
      { surface: "api", operation: "no-field", status: "SKIP_PREREQUISITE" },
      { surface: "mcp", operation: "compacted", status: "SKIP_UNSUPPORTED" },
    ],
    trackedArtifactCount: 0,
  });
});

function emptyAdapters() {
  return Object.fromEntries(["comments", "files", "items", "groups"].map((family) => [family, {
    list: async () => [],
    remove: async () => {},
  }]));
}

test("cleanup rejects malformed later pages and waits for a pending create before reconciliation", async () => {
  for (const invalid of [{ data: null }, { data: [] }, { data: [], hasMore: 1 }]) {
    await assert.rejects(collectPages(async page => page === 1 ? { data: [], hasMore: true } : invalid), /invalid cleanup page/);
  }
  const create = Promise.withResolvers();
  const events = [];
  const shutdown = createShutdownCoordinator({
    stopAndDrain: async () => { events.push("stop"); await create.promise; },
    cleanup: async () => events.push("scan"),
    exit: () => events.push("exit"),
  });
  const done = shutdown(143);
  await Promise.resolve();
  assert.deepEqual(events, ["stop"]);
  create.resolve();
  await done;
  assert.deepEqual(events, ["stop", "scan", "exit"]);
});

test("an interrupted live sweep settles its create, then deletes the exact created item", () => {
  function fixture() {
    let interrupted = false;
    globalThis.fetch = async (url, { method }) => {
      const path = new URL(url).pathname;
      if (method === "POST" && !interrupted) {
        interrupted = true;
        process.emit("SIGTERM");
        await new Promise(resolve => setImmediate(resolve));
        console.log("create settled");
        return Response.json({ id: 17 }, { status: 201 });
      }
      if (interrupted) console.log(method, path);
      return Response.json({ data: [], hasMore: false });
    };
  }
  const preload = "data:text/javascript," + encodeURIComponent(`(${fixture.toString()})();`);
  const result = spawnSync(process.execPath, ["--import", preload, fileURLToPath(new URL("./live-workspace-sweep.mjs", import.meta.url))], {
    env: { PLAKY115_API_KEY: "fixture", PLAKY115_SMOKE_SPACE_ID: "1", PLAKY115_SMOKE_BOARD_ID: "2",
      PLAKY115_SMOKE_ALLOW_ARCHIVE: "1", PLAKY115_LIVE_SDK: "0", PLAKY115_LIVE_CLI: "0", PLAKY115_LIVE_MCP: "0" },
    timeout: 5000, encoding: "utf8",
  });
  assert.equal(result.status, 143, result.stderr);
  const events = result.stdout.trim().split(/\r?\n/);
  assert.deepEqual(events.slice(0, 2), ["create settled", "DELETE /v1/public/spaces/1/boards/2/items/17"]);
  assert.ok(events.length > 2 && events.slice(2).every(event => event.startsWith("GET ")));
});

// The fake replaces fetch inside the sweep process only. The CLI section spawns a binary that would call
// its configured host, so this runner never enables it.
function runFakeAPISweep(options = {}, { mcp = false } = {}) {
  const fake = new URL("./live/fake-plaky.mjs", import.meta.url).href;
  const preload = "data:text/javascript," + encodeURIComponent(
    `import { createFakePlaky } from ${JSON.stringify(fake)}; globalThis.fetch = createFakePlaky(${JSON.stringify(options)}).fetch;`,
  );
  const result = spawnSync(process.execPath, ["--import", preload, fileURLToPath(new URL("./live-workspace-sweep.mjs", import.meta.url))], {
    env: { PATH: process.env.PATH, PLAKY115_API_KEY: "fixture", PLAKY115_SMOKE_SPACE_ID: "1", PLAKY115_SMOKE_BOARD_ID: "2",
      PLAKY115_SMOKE_ALLOW_ARCHIVE: "1", PLAKY115_LIVE_SDK: "0", PLAKY115_LIVE_CLI: "0", PLAKY115_LIVE_MCP: mcp ? "1" : "0" },
    timeout: mcp ? 60000 : 10000, encoding: "utf8",
  });
  const operations = result.status === 0 ? JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)).operations : [];
  return { result, statuses: Object.fromEntries(operations.map(entry => [`${entry.surface} ${entry.operation}`, entry.status])), operations };
}

const fieldWrites = ["updateItemField", "updateItemFields", "updateItemFields.rejected"];
const commentWrites = ["updateItemComment", "replaceCommentReactions", "deleteItemComment"];

test("the direct API sweep reads back field, comment and reaction writes and leaves nothing behind", () => {
  for (const fields of [undefined, [{ key: "notes-1", title: "Notes", type: "RICH_TEXT" }]]) {
    const { result, statuses, operations } = runFakeAPISweep({ fields });
    assert.equal(result.status, 0, result.stderr);
    for (const operation of [...fieldWrites, ...commentWrites]) assert.equal(statuses[`api ${operation}`], "ok", operation);
    assert.deepEqual(operations.at(-1).leftovers, { comments: 0, files: 0, items: 0, groups: 0 });
  }
});

test("the direct API sweep fails when a write is not reflected or a rejected update is applied", () => {
  for (const name of [
    "field-update-ignored", "rejected-update-applied", "comment-update-ignored",
    "reactions-not-cleared", "comment-delete-ignored", "comment-delete-body",
  ]) {
    const { result } = runFakeAPISweep({ fault: { name } });
    assert.equal(result.status, 1, name);
    assert.equal(result.stderr.trim().split(/\r?\n/).at(-1), '{"status":"failed"}', name);
  }
});

test("a board without a NUMBER, STRING or RICH_TEXT field skips its field writes explicitly", () => {
  const { result, statuses } = runFakeAPISweep({ fields: [{ key: "status-1", title: "Status", type: "STATUS" }] });
  assert.equal(result.status, 0, result.stderr);
  for (const operation of fieldWrites) assert.equal(statuses[`api ${operation}`], "SKIP_PREREQUISITE", operation);
  for (const operation of commentWrites) assert.equal(statuses[`api ${operation}`], "ok", operation);
});

// The MCP section runs the built server in process, so these tests build both packages once.
let liveBuilds;
function runFakeMcpSweep(options = {}) {
  liveBuilds ??= ["sdk", "mcp-server"].map(prefix => execFileSync("npm", ["--prefix", prefix, "run", "build"], { cwd: root, stdio: "pipe" }));
  return runFakeAPISweep(options, { mcp: true });
}

test("the MCP sweep reads board fields, field values and comment updatedAt from raw tool payloads", () => {
  const { result, statuses, operations } = runFakeMcpSweep();
  assert.equal(result.status, 0, result.stderr);
  for (const operation of [
    "tool plaky_get_board fields", "tool plaky_get_item fields", "tool plaky_find item fields", "updateItemComment.updatedAt",
    ...fieldWrites, ...commentWrites,
  ]) {
    assert.equal(statuses[`mcp ${operation}`], "ok", operation);
  }
  // The only check the MCP surface cannot make: its void tools return an ok receipt, never the response body.
  assert.deepEqual(
    operations.filter(entry => entry.status === "SKIP_UNSUPPORTED")
      .map(({ surface, operation, surfaceDiscardsVoidBody }) => ({ surface, operation, surfaceDiscardsVoidBody })),
    [{ surface: "mcp", operation: "deleteItemComment.emptyBody", surfaceDiscardsVoidBody: true }],
  );
  assert.deepEqual(operations.at(-1).leftovers, { comments: 0, files: 0, items: 0, groups: 0 });
});

test("the MCP sweep fails when a raw tool payload does not show the write", () => {
  for (const name of [
    "field-update-ignored", "field-update-unreported", "comment-update-ignored", "comment-updated-at-missing", "comment-delete-ignored",
  ]) {
    const { result } = runFakeMcpSweep({ fault: { name, surface: "mcp" } });
    assert.equal(result.status, 1, name);
    assert.equal(result.stderr.trim().split(/\r?\n/).at(-1), '{"status":"failed"}', name);
  }
});

test("malformed discovery lists fail cleanup and still run final reconciliation", async () => {
  const ledger = createArtifactLedger(createRunMarker(RUN_A));
  const adapters = emptyAdapters();
  let scans = 0;
  adapters.files.list = async () => { scans++; return { data: null }; };
  await assert.rejects(cleanupOwnedArtifacts({ ledger, adapters }), error =>
    error instanceof AggregateError && error.errors.every(issue => /list must return an array/.test(issue.cause.message)));
  assert.equal(scans, 2);
});
