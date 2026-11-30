import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, beforeEach } from "node:test";
import {
  PlakyClient,
  PlakyCsvSchemaChangeError,
  PlakyReadOnlyError,
  PlakyMaterializationLimitError,
  PlakyOutputLimitError,
  PlakyPartialMutationError,
  PlakyResponseContractError,
  workspaceMap,
  searchItems,
  searchItemsDetailed,
  bulkUpdateItems,
  exportItems,
  readItemChunk,
  readItemExportChunk,
  iterateItemChunks,
  iterateItemExportChunks,
} from "../esm/index.js";

let fetchMock;
beforeEach(() => {
  fetchMock = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  globalThis.fetch = async (url, init) => fetchMock(url.toString(), init);
});

function directScopeResponse(url) {
  if (url.endsWith("/v1/public/spaces/1")) {
    return new Response(JSON.stringify({ id: 1, title: "Ops" }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.endsWith("/v1/public/spaces/1/boards/11")) {
    return new Response(JSON.stringify({ id: 11, title: "Roadmap" }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return undefined;
}

test("workspaceMap uses expanded boards across the paginated space sequence", async () => {
  let spaceCalls = 0;
  let boardCalls = 0;
  fetchMock = (u) => {
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      spaceCalls++;
      const url = new URL(u);
      assert.equal(url.searchParams.get("expand"), "board");
      if (url.searchParams.get("page") === "1") {
        return new Response(JSON.stringify({ data: [{ id: 1, title: "Ops", boards: [{ id: 11, title: "Roadmap" }] }], hasMore: true }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ data: [{ id: 2, title: "Eng", boards: [{ id: 21, title: "Bugs" }] }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/\d+\/boards(\?|$)/)) {
      boardCalls++;
      return new Response(JSON.stringify({ data: [], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  const map = await workspaceMap(c);
  assert.deepEqual(map.map((entry) => entry.id), [1, 2]);
  assert.equal(map[0].boards[0].title, "Roadmap");
  assert.equal(map[1].boards[0].title, "Bugs");
  assert.equal(spaceCalls, 2);
  assert.equal(boardCalls, 0);
});

test("workspaceMap falls back only when an expanded space omits boards", async () => {
  let boardCalls = 0;
  fetchMock = (u) => {
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({
        data: [
          { id: 1, title: "Empty", boards: [] },
          { id: 2, title: "Legacy" },
          { title: "Missing ID" },
        ],
        hasMore: false,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/2\/boards(\?|$)/)) {
      boardCalls++;
      return new Response(JSON.stringify({ data: [{ id: 21, title: "Fallback" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected request ${u}`);
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });

  const map = await workspaceMap(c);

  assert.deepEqual(map.map((entry) => entry.boards.map((board) => board.title)), [[], ["Fallback"], []]);
  assert.equal(boardCalls, 1);
});

test("workspaceMap preserves an empty partial space page without board requests", async () => {
  let spaceCalls = 0;
  let boardCalls = 0;
  fetchMock = (u) => {
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      spaceCalls++;
      return new Response(JSON.stringify({ data: [], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    boardCalls++;
    return new Response(JSON.stringify({ data: [], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });

  assert.deepEqual(await workspaceMap(c), []);
  assert.equal(spaceCalls, 1);
  assert.equal(boardCalls, 0);
});

test("workspaceMap resolves the space collection once and preserves order", async () => {
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  let spaceListCalls = 0;
  let boardListCalls = 0;
  c.spaces.iterate = (options) => {
    spaceListCalls++;
    assert.deepEqual(options, { expand: ["board"] });
    return [
      { id: 3, title: "Third", boards: [{ id: 31, title: "C" }] },
      { id: 1, title: "First", boards: [{ id: 11, title: "A" }] },
    ];
  };
  c.boards.iterate = () => {
    boardListCalls++;
    return [];
  };

  const map = await workspaceMap(c);

  assert.deepEqual(map.map((entry) => entry.id), [3, 1]);
  assert.equal(spaceListCalls, 1);
  assert.equal(boardListCalls, 0);
});

test("bulkUpdateItems with dryRun records dry-run per update without calling write", async () => {
  let writeCalls = 0;
  fetchMock = (u, init) => {
    const direct = directScopeResponse(u);
    if (direct) return direct;
    if (init?.method === "PATCH") {
      writeCalls++;
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/items")) {
      return new Response(JSON.stringify({ data: [], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/\d+\/boards(\?|$)/)) {
      return new Response(JSON.stringify({ data: [{ id: 11, title: "Roadmap" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Ops" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  const out = await bulkUpdateItems(c, {
    space: 1,
    board: 11,
    updates: [{ itemId: 100, body: { Status: "Done" } }, { itemId: 101, body: { Status: "In Progress" } }],
    dryRun: true,
  });
  assert.equal(writeCalls, 0);
  assert.equal(out.length, 2);
  assert.ok(out.every((r) => r.status === "planned" && r.phase === "preflight" && r.attempted === false));
  assert.equal(out[0].targetIds.itemId, "100");
});

test("bulkUpdateItems reports updated/error per item and continues past a failure", async () => {
  fetchMock = (u, init) => {
    const direct = directScopeResponse(u);
    if (direct) return direct;
    if (init?.method === "PATCH") {
      if (u.includes("/items/101/")) {
        return new Response(JSON.stringify({ message: "boom" }), { status: 500, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ id: 100 }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/\d+\/boards(\?|$)/)) {
      return new Response(JSON.stringify({ data: [{ id: 11, title: "Roadmap" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Ops" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x", maxRetries: 0 });
  const out = await bulkUpdateItems(c, {
    space: 1,
    board: 11,
    updates: [{ itemId: 100, body: { Status: "Done" } }, { itemId: 101, body: { Status: "X" } }],
  });
  assert.equal(out.length, 2);
  assert.equal(out[0].status, "completed");
  assert.equal(out[0].mayHaveCommitted, false);
  assert.equal(out[1].status, "ambiguous");
  assert.equal(out[1].mayHaveCommitted, true);
  assert.equal(out[1].error?.message, "boom");
});

test("bulkUpdateItems can stop after an ambiguous write failure", async () => {
  let writeCalls = 0;
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  c.spaces.listAll = async () => [{ id: 1, title: "Ops" }];
  c.boards.listAll = async () => [{ id: 11, title: "Roadmap" }];
  c.spaces.get = async () => ({ id: 1, title: "Ops" });
  c.boards.get = async () => ({ id: 11, title: "Roadmap" });
  c.items.updateFields = async (_input, options) => {
    options.onBeforeDispatch();
    writeCalls++;
    throw new Error("possibly committed");
  };

  await assert.rejects(bulkUpdateItems(c, {
    space: 1,
    board: 11,
    updates: [{ itemId: 100, body: {} }, { itemId: 101, body: {} }],
    throwOnError: true,
  }), (error) => {
    assert.ok(error instanceof PlakyPartialMutationError);
    assert.equal(error.failedIndex, 0);
    assert.equal(error.receipts.length, 2);
    assert.equal(error.receipts[0].status, "ambiguous");
    assert.equal(error.receipts[1].status, "planned");
    assert.equal(error.cause?.message, "possibly committed");
    return true;
  });
  assert.equal(writeCalls, 1);
});

test("bulkUpdateItems forwards cancellation to the in-flight write", async () => {
  const controller = new AbortController();
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  c.spaces.listAll = async () => [{ id: 1, title: "Ops" }];
  c.boards.listAll = async () => [{ id: 11, title: "Roadmap" }];
  c.spaces.get = async () => ({ id: 1, title: "Ops" });
  c.boards.get = async () => ({ id: 11, title: "Roadmap" });
  c.items.updateFields = async (_input, options) => {
    assert.equal(options?.signal, controller.signal);
    options.onBeforeDispatch();
    controller.abort();
    throw options.signal.reason;
  };

  await assert.rejects(bulkUpdateItems(c, {
    space: 1,
    board: 11,
    updates: [{ itemId: 100, body: {} }],
    signal: controller.signal,
    throwOnError: true,
  }), (error) => {
    assert.ok(error instanceof PlakyPartialMutationError);
    assert.equal(error.receipts[0].status, "ambiguous");
    assert.equal(error.cause?.name, "AbortError");
    return true;
  });
});

test("bulkUpdateItems validates every update before resolving or writing", async () => {
  let fetchCalls = 0;
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error("preflight validation must not fetch");
  };

  await assert.rejects(bulkUpdateItems(c, {
    space: 1,
    board: 11,
    updates: [
      { itemId: "9007199254740993", body: {} },
      { itemId: 101, body: [] },
    ],
  }), error => {
    assert.ok(error instanceof PlakyPartialMutationError);
    assert.match(error.message, /plain object/);
    assert.equal(error.failedIndex, 1);
    assert.deepEqual(error.receipts.map(r => [r.status, r.attempted, r.mayHaveCommitted]), [
      ["planned", false, false], ["failed", false, false],
    ]);
    return true;
  });
  assert.equal(fetchCalls, 0);
});

test("bulkUpdateItems preserves completed receipts when progress reporting fails", async () => {
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  c.spaces.get = async () => ({ id: 1, title: "Ops" });
  c.boards.get = async () => ({ id: 11, title: "Roadmap" });
  c.items.updateFields = async () => ({ id: "9007199254740993" });

  await assert.rejects(bulkUpdateItems(c, {
    space: 1,
    board: 11,
    updates: [{ itemId: "9007199254740993", body: {} }, { itemId: 101, body: {} }],
    onProgress: async () => { throw new Error("callback failed"); },
  }), (error) => {
    assert.ok(error instanceof PlakyPartialMutationError);
    assert.equal(error.receipts[0].status, "completed");
    assert.equal(error.receipts[0].targetIds.itemId, "9007199254740993");
    assert.equal(error.receipts[1].status, "planned");
    assert.equal(error.cause?.message, "callback failed");
    return true;
  });
});

test("exportItems csv byte-matches the shared safe and raw fixtures", async () => {
  const fixtureItems = JSON.parse(readFileSync(new URL("../../test/fixtures/export/items.json", import.meta.url), "utf8"));
  const expectedSafe = readFileSync(new URL("../../test/fixtures/export/items.safe.csv", import.meta.url), "utf8");
  const expectedRaw = readFileSync(new URL("../../test/fixtures/export/items.raw.csv", import.meta.url), "utf8");
  fetchMock = (u) => {
    const direct = directScopeResponse(u);
    if (direct) return direct;
    if (u.includes("/items")) {
      return new Response(JSON.stringify({ data: fixtureItems, hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/\d+\/boards(\?|$)/)) {
      return new Response(JSON.stringify({ data: [{ id: 11, title: "Roadmap" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Ops" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  assert.equal(await exportItems(c, { space: 1, board: 11, format: "csv" }), expectedSafe);
  assert.equal(await exportItems(c, { space: 1, board: 11, format: "csv", csvSafety: "raw" }), expectedRaw);
});

test("exportItems jsonl serializes each item to a line", async () => {
  fetchMock = (u) => {
    const direct = directScopeResponse(u);
    if (direct) return direct;
    if (u.includes("/items")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "A" }, { id: 2, title: "B" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/\d+\/boards(\?|$)/)) {
      return new Response(JSON.stringify({ data: [{ id: 11, title: "Roadmap" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Ops" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  const out = await exportItems(c, { space: 1, board: 11, format: "jsonl" });
  const lines = out.split("\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]), { id: 1, title: "A" });
});

test("searchItems filters by title fragment", async () => {
  fetchMock = (u) => {
    const direct = directScopeResponse(u);
    if (direct) return direct;
    if (u.includes("/items")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Ship API wrapper" }, { id: 2, title: "Bug triage" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/\d+\/boards(\?|$)/)) {
      return new Response(JSON.stringify({ data: [{ id: 11, title: "Roadmap" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Ops" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  const items = await searchItems(c, { space: 1, board: 11, query: "wrapper" });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Ship API wrapper");
});

test("searchItems matches a field value, not just the title", async () => {
  fetchMock = (u) => {
    const direct = directScopeResponse(u);
    if (direct) return direct;
    if (u.includes("/items")) {
      return new Response(JSON.stringify({ data: [
        { id: 1, title: "Task one", fields: [{ key: "status-1", title: "Status", type: "STATUS", value: "Blocked" }] },
        { id: 2, title: "Task two", fields: [{ key: "status-1", title: "Status", type: "STATUS", value: "Done" }] },
      ], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.match(/\/spaces\/\d+\/boards(\?|$)/)) {
      return new Response(JSON.stringify({ data: [{ id: 11, title: "Roadmap" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.endsWith("/spaces") || u.includes("/spaces?")) {
      return new Response(JSON.stringify({ data: [{ id: 1, title: "Ops" }], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const c = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  const items = await searchItems(c, { space: 1, board: 11, query: "blocked" });
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 1);
});

function detailedSearchClient(pages) {
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  client.spaces.listAll = async () => [{ id: 1, title: "Ops" }];
  client.boards.listAll = async () => [{ id: 11, title: "Roadmap" }];
  client.spaces.get = async () => ({ id: 1, title: "Ops" });
  client.boards.get = async () => ({ id: 11, title: "Roadmap" });
  const requests = [];
  client.items.list = async (params) => {
    requests.push(params);
    return pages[params.page - 1] ?? { data: [], hasMore: false };
  };
  return { client, requests };
}

test("searchItemsDetailed walks pages and searches stable nested field values", async () => {
  const { client, requests } = detailedSearchClient([
    {
      data: [
        { id: 1, title: "First", fields: [{ value: { z: false, a: ["quiet", { count: 7 }] } }] },
        { id: 2, title: "Second", fields: [{ value: "no match" }] },
      ],
      hasMore: true,
    },
    { data: [{ id: 3, title: "Third", fields: [{ value: [null, "Needle"] }] }], hasMore: false },
  ]);

  const result = await searchItemsDetailed(client, { space: 1, board: 11, query: "needle" });

  assert.deepEqual(result.data.map((item) => item.id), [3]);
  assert.deepEqual(result, { data: result.data, scanned: 3, matched: 1, complete: true, truncated: false });
  assert.deepEqual(requests.map(({ page, pageSize }) => ({ page, pageSize })), [
    { page: 1, pageSize: 100 },
    { page: 2, pageSize: 100 },
  ]);
});

test("searchItemsDetailed reports scan-limit truncation and nextPage without over-fetching", async () => {
  const { client, requests } = detailedSearchClient([
    { data: [{ id: 1, title: "one" }, { id: 2, title: "two" }], hasMore: true },
    { data: [{ id: 3, title: "three" }], hasMore: false },
  ]);

  const result = await searchItemsDetailed(client, { space: 1, board: 11, query: "", limit: 2 });

  assert.deepEqual(result.data.map((item) => item.id), [1, 2]);
  assert.deepEqual(result, {
    data: result.data,
    scanned: 2,
    matched: 2,
    complete: false,
    truncated: true,
    continuation: { page: 2, index: 0 },
    nextPage: 2,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pageSize, 100);
});

test("searchItemsDetailed treats an exact complete boundary as not truncated", async () => {
  const { client } = detailedSearchClient([
    { data: [{ id: 1, title: "one" }, { id: 2, title: "two" }], hasMore: false },
  ]);

  const result = await searchItemsDetailed(client, { space: 1, board: 11, query: "", limit: 2 });

  assert.deepEqual(result, { data: result.data, scanned: 2, matched: 2, complete: true, truncated: false });
  assert.equal("nextPage" in result, false);
});

test("searchItemsDetailed preserves empty and whitespace query compatibility", async () => {
  const empty = detailedSearchClient([{ data: [{ id: 1, title: "one" }, { id: 2, title: "two" }], hasMore: false }]);
  const whitespace = detailedSearchClient([{ data: [{ id: 1, title: "one" }, { id: 2, title: "has space" }], hasMore: false }]);

  assert.equal((await searchItemsDetailed(empty.client, { space: 1, board: 11, query: "" })).matched, 2);
  assert.deepEqual((await searchItemsDetailed(whitespace.client, { space: 1, board: 11, query: " " })).data.map((item) => item.id), [2]);
});

test("searchItemsDetailed validates the scan limit before resolving entities", async () => {
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const { client, requests } = detailedSearchClient([]);
    await assert.rejects(searchItemsDetailed(client, { space: 1, board: 11, query: "x", limit }), /limit/);
    assert.equal(requests.length, 0);
  }
});

test("deprecated searchItems remains an array-returning compatibility wrapper", async () => {
  const { client } = detailedSearchClient([{ data: [{ id: 1, title: "match" }], hasMore: false }]);
  const result = await searchItems(client, { space: 1, board: 11, query: "match" });
  assert.ok(Array.isArray(result));
  assert.deepEqual(result.map((item) => item.id), [1]);
});

function chunkClient(pages, boardFields = []) {
  const client = new PlakyClient({ apiKey: "test-api-key", serverURL: "https://x" });
  client.spaces.get = async () => ({ id: 1, title: "Ops" });
  client.boards.get = async () => ({ id: 11, title: "Roadmap", fields: boardFields });
  const requests = [];
  client.items.list = async (params) => {
    requests.push(params);
    return pages[params.page - 1] ?? { data: [], hasMore: false };
  };
  return { client, requests };
}

test("bounded item chunks honor exact UTF-8 byte boundaries", async () => {
  const items = [{ id: 1, title: "Ž" }, { id: 2, title: "世界" }];
  const maxBytes = new TextEncoder().encode(JSON.stringify(items[0]) + JSON.stringify(items[1])).byteLength;
  const { client } = chunkClient([{ data: items, hasMore: false }]);
  const result = await readItemChunk(client, { space: 1, board: 11, maxBytes });
  assert.equal(result.bytes, maxBytes);
  assert.equal(result.complete, true);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.data.map((item) => item.id), [1, 2]);
});

test("bounded item chunks reject an oversized single item before returning it", async () => {
  const item = { id: 1, title: "too large" };
  const { client } = chunkClient([{ data: [item], hasMore: false }]);
  await assert.rejects(
    readItemChunk(client, { space: 1, board: 11, maxBytes: new TextEncoder().encode(JSON.stringify(item)).byteLength - 1 }),
    (error) => error instanceof PlakyOutputLimitError && error.limit === "bytes",
  );
});

test("bounded item chunks resume at an exact page index without duplicates", async () => {
  const { client, requests } = chunkClient([
    { data: [{ id: 1 }, { id: 2 }], hasMore: true },
    { data: [{ id: 3 }], hasMore: false },
  ]);
  const first = await readItemChunk(client, { space: 1, board: 11, maxItems: 1 });
  assert.deepEqual(first.data.map((item) => item.id), [1]);
  assert.deepEqual(first.nextCursor, { page: 1, index: 1 });
  const second = await readItemChunk(client, { space: 1, board: 11, cursor: first.nextCursor, maxItems: 10 });
  assert.deepEqual(second.data.map((item) => item.id), [2, 3]);
  assert.equal(second.complete, true);
  assert.deepEqual(requests.map(({ page }) => page), [1, 1, 2]);
});

test("closing a bounded chunk iterator stops future page calls", async () => {
  const { client, requests } = chunkClient([
    { data: [{ id: 1 }, { id: 2 }], hasMore: true },
    { data: [{ id: 3 }], hasMore: false },
  ]);
  const iterator = iterateItemChunks(client, { space: 1, board: 11, maxItems: 1 });
  const first = await iterator.next();
  assert.equal(first.done, false);
  await iterator.return();
  await iterator.next();
  assert.deepEqual(requests.map(({ page }) => page), [1]);
});

test("malformed bounded pages cannot produce a complete result", async () => {
  const { client } = chunkClient([{ data: [], hasMore: true }]);
  await assert.rejects(
    readItemChunk(client, { space: 1, board: 11 }),
    (error) => error instanceof PlakyResponseContractError,
  );
});

test("legacy materializing exports fail explicitly at the item cap", async () => {
  const { client } = chunkClient([{ data: [{ id: 1 }, { id: 2 }], hasMore: false }]);
  await assert.rejects(
    exportItems(client, { space: 1, board: 11, format: "jsonl", maxItems: 1 }),
    (error) => error instanceof PlakyMaterializationLimitError && error.limit === "items",
  );
});

test("CSV export chunks keep one schema and emit one header", async () => {
  const { client } = chunkClient([
    { data: [{ id: 1, title: "A", fields: [{ key: "status", name: "Status", value: "Open" }] }], hasMore: true },
    { data: [{ id: 2, title: "B", extra: null, fields: [{ key: "status", name: "Status", value: "Done" }] }], hasMore: false },
  ], [{ key: "status", name: "Status" }]);
  const chunks = [];
  for await (const chunk of iterateItemExportChunks(client, { space: 1, board: 11, format: "csv", maxItems: 1 })) chunks.push(chunk);
  assert.equal(chunks.length, 2);
  assert.match(chunks[0].body, /Status/);
  assert.doesNotMatch(chunks[1].body, /extra/);
  assert.equal(chunks[1].body.split("\n").length, 2);
  assert.equal(chunks[1].complete, true);
});

test("a 150-item scan over 200 items resumes at the exact remaining 50 with a fixed wire page size", async () => {
  const { client } = detailedSearchClient([]);
  const items = Array.from({ length: 200 }, (_, id) => ({ id }));
  const requests = [];
  client.items.list = async ({ page, pageSize }) => {
    requests.push([page, pageSize]);
    return { data: items.slice((page - 1) * pageSize, page * pageSize), hasMore: page * pageSize < items.length };
  };
  const params = { space: 1, board: 11, query: "" };
  const first = await searchItemsDetailed(client, { ...params, limit: 150 });
  assert.deepEqual(first.continuation, { page: 2, index: 50 });
  assert.equal(first.nextPage, 2);
  const second = await searchItemsDetailed(client, { ...params, cursor: first.continuation, limit: 50 });
  assert.equal(second.complete, true);
  assert.deepEqual([...first.data, ...second.data], items);
  assert.deepEqual(requests, [[1, 100], [2, 100], [2, 100]]);
});

test("CSV headers protect formulas before assigning unique display names and count keyless definitions per label", async () => {
  const fields = [
    { name: "A", value: "first" }, { name: "B", value: "second" },
    { key: "a", name: "=SUM(1)", value: "third" }, { key: "b", name: "'=SUM(1)", value: "fourth" },
  ];
  const item = { "@name": "a", "'@name": "b", fields };
  const { client } = chunkClient([{ data: [item], hasMore: false }]);
  let boardReads = 0;
  client.boards.get = async () => {
    boardReads++;
    return { id: 11, fields: fields.map(({ key, name }) => ({ key, name })) };
  };
  const params = { space: 1, board: 11, format: "csv" };
  const safe = await exportItems(client, params);
  const [header, row] = safe.trimEnd().split("\n");
  assert.deepEqual(header.split(","), ["'@name", "'@name [#1]", "'=SUM(1) [b]", "'=SUM(1) [a]", "A", "B"]);
  assert.deepEqual(row.split(","), ["b", "a", "fourth", "third", "first", "second"]);
  const raw = await exportItems(client, { ...params, csvSafety: "raw" });
  assert.equal(raw.split("\n")[0], "'@name,@name,'=SUM(1),=SUM(1),A,B");
  boardReads = 0;
  await assert.rejects(readItemExportChunk(client, params), PlakyCsvSchemaChangeError);
  client.items.list = async () => ({ data: [{ fields }], hasMore: false });
  const chunk = await readItemExportChunk(client, params);
  assert.ok(chunk.body.split("\n")[0].endsWith(",'=SUM(1) [b],'=SUM(1) [a],A,B"));
  assert.ok(chunk.body.trimEnd().endsWith(",fourth,third,first,second"));
  assert.equal(boardReads, 2);
});

test("chunked exports render each accepted row once and preserve byte counts", async () => {
  for (const format of ["csv", "jsonl"]) {
    let renders = 0;
    const item = { id: 1, get title() { renders++; return "é"; } };
    const { client } = chunkClient([{ data: [item], hasMore: false }]);
    const result = await readItemExportChunk(client, { space: 1, board: 11, format });
    assert.equal(renders, 1);
    assert.equal(result.bytes, Buffer.byteLength(result.body));
  }
});

test("workspaceMap stops at the aggregate space and board budgets before fetching another page", async () => {
  for (const opts of [{ maxItems: 2 }, { maxBytes: 45 }]) {
    const calls = [];
    const client = new PlakyClient({ apiKey: "test-api-key", fetch: async url => {
      const { pathname, searchParams } = new URL(url);
      calls.push([pathname, searchParams.get("page")]);
      if (pathname.endsWith("/spaces")) return Response.json({ data: [{ id: 1 }], hasMore: true });
      return Response.json({ data: [{ id: 2 }, { id: 3, title: "long board title" }], hasMore: true });
    } });
    await assert.rejects(workspaceMap(client, opts), PlakyMaterializationLimitError);
    assert.deepEqual(calls, [["/v1/public/spaces", "1"], ["/v1/public/spaces/1/boards", "1"]]);
  }
});

test("bulk receipts distinguish validation and 4xx from uncertain transport and server failures", async () => {
  const attemptedIds = [];
  const client = new PlakyClient({
    apiKey: "test-api-key",
    interceptors: { request(context) {
      if (context.url.includes("/items/2/")) throw new TypeError("rejected before dispatch");
      return context;
    } },
    fetch: async url => {
      const direct = directScopeResponse(url);
      if (direct) return direct;
      const id = new URL(url).pathname.split("/").at(-2);
      attemptedIds.push(id);
      if (id === "5") throw new TypeError("connection closed");
      return Response.json({}, { status: id === "3" ? 422 : id === "4" ? 503 : 200 });
    },
  });
  const circular = {};
  circular.self = circular;
  const receipts = await bulkUpdateItems(client, {
    space: 1, board: 11,
    updates: [1, 2, 3, 4, 5, 6].map(itemId => ({ itemId, body: itemId === 1 ? circular : {} })),
  });
  assert.deepEqual(attemptedIds, ["3", "4", "5", "6"]);
  assert.deepEqual(receipts.map(r => [r.status, r.phase, r.attempted, r.mayHaveCommitted]), [
    ["failed", "preflight", false, false], ["failed", "preflight", false, false], ["failed", "response", true, false],
    ["ambiguous", "response", true, true], ["ambiguous", "response", true, true], ["completed", "completed", true, false],
  ]);
});

test("bulk updates snapshot caller JSON before starting asynchronous scope resolution", async () => {
  const { client } = detailedSearchClient([]);
  const updates = [{ itemId: 1, body: { field: { value: "before" } } }];
  let sent;
  client.items.updateFields = async params => { sent = params.body; return {}; };
  const pending = bulkUpdateItems(client, { space: 1, board: 11, updates });
  updates[0].body.field.value = "after";
  await pending;
  assert.equal(sent.field.value, "before");
});

test("CSV name resolution fetches full board fields only if the list response omits them", async () => {
  for (const hasFields of [true, false]) {
    const { client } = chunkClient([{ data: [{ id: 1 }], hasMore: false }]);
    const fields = [{ name: "Later" }];
    client.boards.listAll = async () => [{ id: 11, title: "Roadmap", ...(hasFields ? { fields } : {}) }];
    let reads = 0;
    client.boards.get = async () => { reads++; return { id: 11, fields }; };
    const chunk = await readItemExportChunk(client, { space: 1, board: "Roadmap", format: "csv" });
    const [header, row] = chunk.body.trimEnd().split("\n");
    assert.equal(header.split(",").at(-1), "Later");
    assert.equal(row.split(",").at(-1), "");
    assert.equal(row.split(",")[header.split(",").indexOf("id")], "1");
    assert.equal(reads, hasFields ? 0 : 1);
  }
});

test("a definite 4xx remains failed when its response body exceeds the byte limit", async () => {
  const { client } = detailedSearchClient([]);
  client.options.maxResponseBytes = 8;
  client.options.fetch = async () => new Response("long error message", { status: 422 });
  const [receipt] = await bulkUpdateItems(client, { space: 1, board: 11, updates: [{ itemId: 3, body: {} }] });
  assert.deepEqual([receipt.status, receipt.attempted, receipt.mayHaveCommitted], ["failed", true, false]);
});

test("bulk preview rejects rewritten resolver writes before dispatch", async () => {
  for (const rewrite of ["getSpace", "getBoard"]) {
    const methods = [];
    const client = new PlakyClient({
      apiKey: "fixture",
      interceptors: { request({ url, init, operationId }) {
        return { url, init: operationId === rewrite ? { ...init, method: "POST" } : init };
      } },
      fetch: async (url, init) => { methods.push(init.method); return directScopeResponse(url); },
    });
    await assert.rejects(bulkUpdateItems(client, { space: 1, board: 11,
      updates: [{ itemId: 3, body: {} }], dryRun: true }), PlakyReadOnlyError);
    assert.deepEqual(methods, rewrite === "getSpace" ? [] : ["GET"]);
  }
});

test("bulk preview snapshots its mode, selectors, updates and progress handler before resolution", async () => {
  const methods = [];
  const client = new PlakyClient({ apiKey: "fixture", fetch: async (url, init) => {
    methods.push(init.method);
    return directScopeResponse(url);
  } });
  const progress = [];
  const params = { space: { id: 1 }, board: { id: 11 }, updates: [{ itemId: 3, body: {} }], dryRun: true,
    onProgress: (done, total) => progress.push([done, total]) };
  const pending = bulkUpdateItems(client, params);
  params.board.id = 12;
  params.dryRun = false;
  params.updates.length = 0;
  params.onProgress = assert.fail;
  params.signal = AbortSignal.abort();
  const [receipt] = await pending;
  assert.equal(receipt.status, "planned");
  assert.equal(receipt.targetIds.itemId, "3");
  assert.deepEqual(methods, ["GET", "GET"]);
  assert.deepEqual(progress, [[1, 1]]);
});

test("408, 429 and undocumented successes produce ambiguous attempted write receipts", async () => {
  for (const status of [408, 429, 202]) {
    const methods = [];
    const client = new PlakyClient({ apiKey: "fixture", fetch: async (url, init) => {
      methods.push(init.method);
      return directScopeResponse(url) ?? Response.json({}, { status });
    } });
    const [receipt] = await bulkUpdateItems(client, { space: 1, board: 11, updates: [{ itemId: 3, body: {} }] });
    assert.deepEqual([receipt.status, receipt.attempted, receipt.mayHaveCommitted], ["ambiguous", true, true]);
    assert.deepEqual(methods, ["GET", "GET", "PATCH"]);
  }
});

test("materialized exports stop on the page that exceeds their byte budget", async () => {
  for (const format of ["jsonl", "csv"]) {
    const { client, requests } = chunkClient([{ data: [{ id: 1 }], hasMore: true }]);
    await assert.rejects(exportItems(client, { space: 1, board: 11, format, maxBytes: 1 }), PlakyMaterializationLimitError);
    assert.deepEqual(requests.map(r => r.page), [1]);
  }
  const sparse = Array.from({ length: 20 }, (_, i) => ({ ["k" + i]: i }));
  const { client, requests } = chunkClient([{ data: sparse, hasMore: true }]);
  await assert.rejects(exportItems(client, { space: 1, board: 11, format: "csv", maxBytes: 300 }), PlakyMaterializationLimitError);
  assert.deepEqual(requests.map(r => r.page), [1]);
});

test("CSV cells retain exact JSON number spellings, sorted keys and literal HTML characters", async () => {
  const values = ['{"url":"https://x.test/?a=1&b=<2>"}', "1.234567890123456789", "1E+100",
    '{"z":[9223372036854775807,"9223372036854775807"],"a":1.2300}', "-0"];
  const fields = values.map((value, index) => '{"key":"k' + index + '","value":' + value + '}');
  const page = '{"data":[{"id":1,"fields":[' + fields.join(",") + ']}],"hasMore":false}';
  const client = new PlakyClient({ apiKey: "fixture", fetch: async url => directScopeResponse(url) ?? new Response(page) });
  const expected = '"{""url"":""https://x.test/?a=1&b=<2>""}",1.234567890123456789,1E+100,' +
    '"{""a"":1.2300,""z"":[9223372036854775807,""9223372036854775807""]}",-0\n';
  const params = { space: 1, board: 11, format: "csv" };
  assert.equal(await exportItems(client, params), "id,k0,k1,k2,k3,k4\n1," + expected);
  assert.ok((await readItemExportChunk(client, params)).body.endsWith("," + expected));
  const ordinary = await client.items.list({ spaceId: 1, boardId: 11 });
  assert.equal(typeof ordinary.data[0].fields[1].value, "number");
  assert.equal(ordinary.data[0].fields[2].value, 1e100);
  assert.deepEqual(ordinary.data[0].fields[3].value.z, ["9223372036854775807", "9223372036854775807"]);
});

const itemColumns = [
  "archived", "board", "commentCount", "createdAt", "createdBy", "deleted", "deletedAt",
  "fileCount", "group", "id", "parent", "ranking", "space", "subitems", "subscribedTeams", "subscribedUsers", "title",
];

test("streaming CSV keeps the ItemResponse columns and the seed schema when resumed on a later page", async () => {
  const { client, requests } = chunkClient([
    { data: [{ id: 1, fields: [{ key: "seed", value: 1 }] }], hasMore: true },
    { data: [{ id: 2, archived: false, fields: [{ key: "boardField", value: "late" }, 5, { value: 1 }, { key: "boardField", value: 2 }] }], hasMore: false },
  ], [{ key: "boardField" }]);
  const params = { space: 1, board: 11, format: "csv", maxItems: 1 };
  const first = await readItemExportChunk(client, params);
  const second = await readItemExportChunk(client, { ...params, cursor: first.nextCursor });
  const header = [...itemColumns, "boardField", "seed"].join(",");
  assert.equal(first.body.split("\n")[0], header);
  assert.equal(second.body.split("\n")[0], header);
  assert.match(second.body.split("\n")[1], /^false,/);
  // Only the first entry of a key has a column; one that is no object or has no label has none.
  assert.match(second.body.split("\n")[1], /,late,$/);
  assert.deepEqual(requests.map(r => r.page), [1, 1, 2]);
});

test("streaming CSV rejects populated unknown columns at the same page and index on resume", async () => {
  for (const unknown of [{ newKey: false }, { fields: [{ key: "newField", value: 0 }] }]) {
    const { client } = chunkClient([
      { data: [{ id: 1 }], hasMore: true },
      { data: [{ id: 2 }, { id: 3, ...unknown }], hasMore: false },
    ]);
    const params = { space: 1, board: 11, format: "csv", maxItems: 1 };
    const iterator = iterateItemExportChunks(client, params);
    await iterator.next();
    const { value } = await iterator.next();
    const check = error => {
      assert.ok(error instanceof PlakyCsvSchemaChangeError);
      assert.equal(error.code, "schema-change");
      assert.deepEqual(error.cursor, { page: 2, index: 1 });
      return true;
    };
    await assert.rejects(iterator.next(), check);
    await assert.rejects(readItemExportChunk(client, { ...params, cursor: value.nextCursor }), check);
  }
});

test("a saved CSV schema survives a board and seed change between calls", async () => {
  const { client } = chunkClient([
    { data: [{ id: 1, fields: [{ key: "seed", value: 1 }] }], hasMore: true },
    { data: [{ id: 2 }], hasMore: false },
  ], [{ key: "original" }]);
  const params = { space: 1, board: 11, format: "csv", maxItems: 1 };
  const first = await readItemExportChunk(client, params);
  const resume = JSON.parse(JSON.stringify({ cursor: first.nextCursor, csvSchema: first.csvSchema }));
  client.boards.get = async () => ({ id: 11, fields: [{ key: "replacement" }] });
  client.items.list = async ({ page }) => {
    assert.equal(page, 2);
    return { data: [{ id: 2, fields: [{ key: "seed", value: "kept" }] }], hasMore: false };
  };
  const last = await readItemExportChunk(client, { ...params, ...resume });
  assert.equal(first.body.split("\n")[0], last.body.split("\n")[0]);
  assert.ok(last.body.endsWith(",kept\n"));
});

test("bulk update records a preflight failure when PATCH is rewritten to GET", async t => {
  const { client } = detailedSearchClient([]);
  const fetch = t.mock.fn(() => Response.json({}));
  client.options.fetch = fetch;
  client.options.interceptors = { request: ({ url, init }) => ({ url, init: { ...init, method: "GET" } }) };
  const [receipt] = await bulkUpdateItems(client, { space: 1, board: 11, updates: [{ itemId: 3, body: {} }] });
  assert.deepEqual([receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted], ["failed", "preflight", false, false]);
  assert.equal(receipt.error.message, "Request interceptor cannot change HTTP method.");
  assert.equal(fetch.mock.callCount(), 0);
});

test("CSV exports yield accumulated rows before a schema change across pages", async () => {
  const { client } = chunkClient([
    { data: [{ id: 1, title: "First", fields: [{ key: "seed", value: 1 }] }], hasMore: true },
    { data: [{ id: 2, fields: [{ key: "later", value: 0 }] }], hasMore: false },
  ]);
  const params = { space: 1, board: 11, format: "csv", pageSize: 1, maxItems: 10 };
  const iterator = iterateItemExportChunks(client, params);
  const { value: first } = await iterator.next();
  assert.deepEqual([first.scanned, first.returned, first.complete, first.truncated], [1, 1, false, true]);
  assert.equal(first.bytes, Buffer.byteLength(first.body));
  assert.match(first.body, /,First,1\n$/);
  assert.deepEqual(first.nextCursor, { page: 2, index: 0 });
  assert.deepEqual(first.csvSchema, [{ name: "seed", key: "seed" }]);
  const failure = { constructor: PlakyCsvSchemaChangeError, cursor: first.nextCursor };
  await assert.rejects(iterator.next(), failure);
  await assert.rejects(readItemExportChunk(client, { ...params, cursor: first.nextCursor, csvSchema: first.csvSchema }), failure);
});
