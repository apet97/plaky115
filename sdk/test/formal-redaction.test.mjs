// Coupled traces for the MutationReceipts model: RecordReceipt publishes every SDK receipt through
// freezeMutationReceipt, which redacts a target ID as one token. An ID that contains the digits of a configured
// key must stay exact (ConfirmedEffectReported). The configured key is process-wide state in the SDK, which is
// why these traces have a file of their own. scripts/verify-formal.mjs binds these exact titles.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bulkUpdateItems, PlakyClient, PlakyPartialMutationError } from "../esm/index.js";

// A key made of digits is remembered and replaced by exact value. Its digits can occur inside an int64 ID.
const apiKey = "36854775";
const marker = "[REDACTED_PLAKY_API_KEY]";
// A JSON number that JavaScript holds exactly, and one beyond it that only a decimal string carries.
const colliding = ["1368547750", "9223372036854775807"];

function fixture(write = () => Response.json({ id: 1 })) {
  const sent = [];
  const client = new PlakyClient({ apiKey, maxRetries: 0, fetch: async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "GET") return Response.json({ id: Number(path.split("/").at(-1)), title: "Entity" });
    sent.push(`${init.method} ${path}`);
    return write(path);
  } });
  return { client, sent };
}

const facts = receipts => receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]);
const targets = itemId => ({ spaceId: "1", boardId: "2", itemId });
const item = id => `PATCH /v1/public/spaces/1/boards/2/items/${id}/fields`;

test("SDK batch receipts under a digits-only configured key keep each item ID that contains its digits", { timeout: 30_000 }, async () => {
  for (const id of colliding) assert.ok(id.includes(apiKey));
  const updates = [...colliding, "7"].map(itemId => ({ itemId, body: { n: 1 } }));

  let { client, sent } = fixture();
  const receipts = await bulkUpdateItems(client, { space: 1, board: 2, updates });
  assert.deepEqual(facts(receipts), [...colliding, "7"].map(id => ["completed", true, false, targets(id)]));
  assert.deepEqual(sent, [...colliding, "7"].map(item));

  // A stopped batch reports the same exact IDs for its completed, ambiguous and unstarted items.
  ({ client, sent } = fixture(path => path.includes("/" + colliding[1] + "/") ? new Response("unavailable", { status: 503 }) : Response.json({ id: 1 })));
  const partial = await bulkUpdateItems(client, { space: 1, board: 2, updates, throwOnError: true })
    .then(() => assert.fail("expected a stopped batch"), caught => caught);
  assert.ok(partial instanceof PlakyPartialMutationError, String(partial));
  assert.deepEqual(facts(partial.receipts), [
    ["completed", true, false, targets(colliding[0])],
    ["ambiguous", true, true, targets(colliding[1])],
    ["planned", false, false, targets("7")],
  ]);
  assert.deepEqual(sent, colliding.map(item));
  assert.equal(JSON.stringify(partial.receipts).includes(marker), false);
});

test("an SDK receipt for an item ID equal to a digits-only configured key carries the redaction marker", { timeout: 30_000 }, async () => {
  const { client, sent } = fixture();
  const receipts = await bulkUpdateItems(client, { space: 1, board: 2, updates: [{ itemId: apiKey, body: { n: 1 } }] });
  // The write goes to the item named, completes once and is reported completed. Only the ID in the receipt is withheld.
  assert.deepEqual(sent, [item(apiKey)]);
  assert.deepEqual(facts(receipts), [["completed", true, false, targets(marker)]]);
});
