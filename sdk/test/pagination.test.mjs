import { iteratePagedChunks, readPagedChunk } from "../esm/runtime/chunks.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { PlakyClient } from "../esm/index.js";
import { paginate } from "../esm/runtime/pagination.js";
import { PlakyResponseContractError } from "../esm/runtime/errors.js";

test("paginated iterator yields across pages", async () => {
  const iterator = paginate(
    async ({ page }) => ({
      data: page === 1 ? [1, 2] : [3],
      hasMore: page === 1,
      raw: { page },
    }),
    { pageSize: 2 },
  );

  const out = [];
  for await (const item of iterator) out.push(item);
  assert.deepEqual(out, [1, 2, 3]);
});

test("pages yields raw page objects", async () => {
  const iterator = paginate(async ({ page }) => ({ data: [page], hasMore: page < 2, raw: { page } }));
  const pages = [];
  for await (const page of iterator.pages()) pages.push(page.raw);
  assert.deepEqual(pages, [{ page: 1 }, { page: 2 }]);
});

test("firstPage returns page one without consuming the iterator", async () => {
  const iterator = paginate(async ({ page }) => ({ data: [page], hasMore: page < 2, raw: { page } }));

  assert.deepEqual((await iterator.firstPage()).data, [1]);

  const out = [];
  for await (const item of iterator) out.push(item);
  assert.deepEqual(out, [1, 2]);
});

test("toArray respects the requested limit", async () => {
  const iterator = paginate(async ({ page }) => ({ data: [page * 10, page * 10 + 1], hasMore: page < 3, raw: { page } }));

  assert.deepEqual(await iterator.toArray(3), [10, 11, 20]);
});

test("iterator limit caps items yielded by for-await and stops fetching", async () => {
  let calls = 0;
  const iterator = paginate(
    async ({ page }) => {
      calls++;
      return { data: [page * 10, page * 10 + 1], hasMore: true, raw: { page } };
    },
    { pageSize: 2, limit: 3 },
  );

  const out = [];
  for await (const item of iterator) out.push(item);
  assert.deepEqual(out, [10, 11, 20]);
  assert.ok(calls <= 2, `fetched ${calls} pages; should stop once the limit is reached`);
});

test("empty page with hasMore true is a response contract error", async () => {
  let calls = 0;
  const iterator = paginate(async () => {
    calls++;
    return { data: [], hasMore: true, raw: {} };
  });

  await assert.rejects(iterator.toArray(), PlakyResponseContractError);
  assert.equal(calls, 1);
});

test("page validation rejects missing, null, and wrong roots before iteration", async () => {
  for (const value of [null, [], new Date(), {}, { data: null, hasMore: false }, { data: [], hasMore: null }]) {
    const iterator = paginate(async () => value);
    await assert.rejects(iterator.firstPage(), PlakyResponseContractError);
  }
});

test("iterator and page iterators retry the same page after a fetcher failure", async () => {
  let iteratorAttempts = 0;
  const iterator = paginate(async ({ page }) => {
    if (page === 1 && iteratorAttempts++ === 0) throw new Error("temporary page failure");
    return { data: [page], hasMore: false, raw: { page } };
  });

  await assert.rejects(iterator.next(), /temporary page failure/);
  assert.deepEqual(await iterator.next(), { done: false, value: 1 });

  let pageAttempts = 0;
  const pages = paginate(async ({ page }) => {
    if (page === 1 && pageAttempts++ === 0) throw new Error("temporary page failure");
    return { data: [page], hasMore: false, raw: { page } };
  }).pages();

  await assert.rejects(pages.next(), /temporary page failure/);
  assert.deepEqual((await pages.next()).value.raw, { page: 1 });
});

test("invalid page size throws RangeError", () => {
  assert.throws(() => paginate(async () => ({ data: [], hasMore: false, raw: {} }), { pageSize: 0 }), RangeError);
});

test("invalid limit throws RangeError", () => {
  assert.throws(() => paginate(async () => ({ data: [], hasMore: false, raw: {} }), { limit: -1 }), RangeError);
});

for (const kind of ["items", "pages", "chunks"]) {
  test(`concurrent ${kind} reads preserve order, retry failed cursors and honor return`, async () => {
    const calls = [];
    const fetcher = async ({ page }) => {
      calls.push(page);
      await Promise.resolve();
      if (calls.length === 1) throw new Error("transient");
      return { data: [page], hasMore: true, raw: page };
    };
    const paged = paginate(fetcher);
    const iterator = kind === "items" ? paged : kind === "pages" ? paged.pages() : iteratePagedChunks(fetcher, { maxItems: 1 });
    const first = iterator.next();
    const second = iterator.next();
    const third = iterator.next();
    const closing = iterator.return();
    const after = iterator.next();
    await assert.rejects(first, /transient/);
    const values = (await Promise.all([second, third])).map(({ value }) => kind === "items" ? value : value.data[0]);
    assert.deepEqual(values, [1, 2]);
    assert.deepEqual(calls, [1, 1, 2]);
    assert.equal((await closing).done, true);
    assert.equal((await after).done, true);
    assert.equal((await iterator.next()).done, true);
  });
}

test("queued chunks sharing one wire page fetch it once", async () => {
  let calls = 0;
  const iterator = iteratePagedChunks(async () => {
    calls++;
    return { data: [1, 2, 3], hasMore: false };
  }, { maxItems: 1 });
  const chunks = await Promise.all([iterator.next(), iterator.next(), iterator.next(), iterator.next()]);
  assert.deepEqual(chunks.slice(0, 3).map(result => result.value.data), [[1], [2], [3]]);
  assert.equal(chunks[3].done, true);
  assert.equal(calls, 1);
});

test("contract errors keep the rejected response out of the error and its diagnostics", async () => {
  const marker = "reflected-secret-marker";
  const client = new PlakyClient({
    apiKey: "test-api-key",
    serverURL: "https://example.test",
    fetch: async () => Response.json({ echo: marker }),
  });
  const scope = { spaceId: 1, boardId: 2, itemId: 3 };
  for (const failure of [
    () => client.spaces.list(),
    () => client.itemFiles.list(scope),
    () => client.comments.list(scope),
    () => paginate(async () => ({ data: marker, hasMore: false })).firstPage(),
    () => readPagedChunk(async () => ({ data: [marker], hasMore: false }), { cursor: { page: 1, index: 2 } }),
  ]) {
    await assert.rejects(failure, (error) => {
      assert.ok(error instanceof PlakyResponseContractError);
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(inspect(error), /reflected-secret-marker/);
      return true;
    });
  }
});
