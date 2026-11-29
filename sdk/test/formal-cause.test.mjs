// Coupled trace for the MutationReceipts model: the SDK replaces a cause, and the parser error of a response
// body, when either quotes the configured key. Neither may change the error class and status that RecordReceipt
// and the MCP attempt recorder classify a write by. scripts/verify-formal.mjs binds this exact title.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bulkUpdateItems, PlakyAbortError, PlakyApiError, PlakyClient, PlakyConnectionError, PlakyDecodeError,
  PlakyPartialMutationError, PlakyTimeoutError,
} from "../esm/index.js";

const apiKey = "formal-cause-plaky-fixture-key";
const families = [PlakyApiError, PlakyDecodeError, PlakyConnectionError, PlakyTimeoutError, PlakyAbortError];

// Each failure is produced twice: once with an ordinary detail and once with the configured key in its place.
const failures = {
  // The cause of the ordinary failure is kept as it is and the cause of the key-quoting one is replaced.
  "connection failure with a plain cause": detail => () => { throw new TypeError("fetch failed for " + detail); },
  "connection failure with a cause chain and a request property": detail => () => {
    throw Object.assign(new TypeError("fetch failed for " + detail), {
      cause: new Error("connect refused: " + detail), request: { headers: { "x-api-key": detail } },
    });
  },
  "success status with a body that is not JSON": detail => () => new Response(`{"id": 100, "note": "${detail}"`, { status: 200 }),
  "rejection with a body that is not JSON": detail => () => new Response(`{"errorLabel": "${detail}"`, { status: 400 }),
  "rejection that quotes the detail in its label": detail => () => Response.json({ errorCode: 400, errorLabel: detail, message: detail }, { status: 400 }),
  "server error with a text body": detail => () => new Response("<html>" + detail, { status: 503 }),
  "timeout whose reason quotes the detail": detail => (_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("timed out for " + detail, "TimeoutError")), { once: true });
  }),
};

async function observe(write) {
  const sends = [];
  const client = new PlakyClient({ apiKey, timeoutMs: 40, maxRetries: 3, fetch: async (url, init) => {
    if (init.method === "GET") return Response.json({ id: new URL(url).pathname.split("/").at(-1) });
    sends.push(init.method);
    return write(url, init);
  } });
  const error = await client.items.updateFields({ spaceId: 1, boardId: 2, itemId: 100, body: {} }).then(() => assert.fail("expected a failure"), caught => caught);
  const partial = await bulkUpdateItems(client, { space: 1, board: 2, updates: [{ itemId: 100, body: {} }], throwOnError: true })
    .then(() => assert.fail("expected a stopped batch"), caught => caught);
  assert.ok(partial instanceof PlakyPartialMutationError);
  const chain = [];
  for (let cause = error; cause instanceof Error && chain.length < 12; cause = cause.cause) {
    chain.push([cause.message, cause.stack, JSON.stringify(Object.entries(cause))].join("\n"));
  }
  return {
    text: [...chain, JSON.stringify(partial.receipts), partial.message].join("\n"),
    facts: {
      class: error.constructor.name, name: error.name, status: error.status,
      families: families.filter(family => error instanceof family).map(family => family.name),
      receipts: partial.receipts.map(receipt => [receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted, receipt.error?.name]),
      sends: sends.length,
    },
  };
}

test("a failure that quotes the configured key keeps the error class, status and write receipt of one that does not", { timeout: 30_000 }, async () => {
  const expected = {
    "connection failure with a plain cause": ["PlakyConnectionError", undefined, "ambiguous", true, true],
    "connection failure with a cause chain and a request property": ["PlakyConnectionError", undefined, "ambiguous", true, true],
    "success status with a body that is not JSON": ["PlakyDecodeError", 200, "ambiguous", true, true],
    "rejection with a body that is not JSON": ["PlakyApiError", 400, "failed", true, false],
    "rejection that quotes the detail in its label": ["PlakyApiError", 400, "failed", true, false],
    "server error with a text body": ["PlakyApiError", 503, "ambiguous", true, true],
    "timeout whose reason quotes the detail": ["PlakyTimeoutError", undefined, "ambiguous", true, true],
  };
  for (const [label, failure] of Object.entries(failures)) {
    const plain = await observe(failure("an ordinary detail"));
    const quoting = await observe(failure(apiKey));
    assert.deepEqual(quoting.facts, plain.facts, label);
    assert.equal(quoting.facts.name, quoting.facts.class, label);
    assert.equal(quoting.text.includes(apiKey), false, label + ": the key reached the error or the receipt");
    const [receipt] = quoting.facts.receipts;
    assert.deepEqual([quoting.facts.families[0], quoting.facts.status, receipt[0], receipt[2], receipt[3]], expected[label], label);
    // One direct write and one batch write: neither failure is retried.
    assert.equal(quoting.facts.sends, 2, label);
  }
});
