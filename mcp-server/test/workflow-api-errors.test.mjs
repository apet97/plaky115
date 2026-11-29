// A curated bulk workflow that stops on a Plaky API error reports that error's status, code, label and
// violations, the same values the raw tool reports for the same upstream reply, and delivers its receipts unchanged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { buildServer } from "../esm/server/index.js";

const secret = ["pl", "k_", "workflow_violation_secret"].join("");
const board = { spaceId: "1", boardId: "2" };
const execute = "plaky_execute_mutation_workflow";

// The three error bodies the live API returns, as in raw-tools.test.mjs.
const replies = {
  validation: {
    body: { errorCode: 4001, errorLabel: "INVALID_ARGUMENT", violations: [
      { fieldName: "status-1", message: "must be one of the configured labels" },
      { fieldName: "f".repeat(200), message: `${"m".repeat(300)} ${secret}` },
      { fieldName: 7, message: `leaked ${secret}` },
      "not an object", null, { other: true },
      ...Array.from({ length: 12 }, (_, index) => ({ fieldName: `field${index}`, message: "invalid" })),
    ] },
    detail: {
      status: 400, code: 4001, label: "INVALID_ARGUMENT", violations: [
        { fieldName: "status-1", message: "must be one of the configured labels" },
        { fieldName: "f".repeat(128), message: "m".repeat(256) },
        { message: "leaked [REDACTED_PLAKY_API_KEY]" },
        ...Array.from({ length: 5 }, (_, index) => ({ fieldName: `field${index}`, message: "invalid" })),
      ],
    },
    summary: { name: "PlakyValidationError", message: "INVALID_ARGUMENT" },
  },
  domain: {
    body: { errorCode: 40010004, errorLabel: "ILLEGAL_ATTRIBUTE_VALUE", message: "Dependency attribute values are not supported via the public API", status: 400 },
    detail: { status: 400, code: 40010004, label: "ILLEGAL_ATTRIBUTE_VALUE" },
    summary: { name: "PlakyValidationError", message: "Dependency attribute values are not supported via the public API" },
  },
  problem: {
    body: { detail: "Failed to convert value", instance: "/v1/public/spaces/1/boards/2/items/101/fields", status: 400, title: "Bad Request" },
    detail: { status: 400 },
    summary: { name: "PlakyValidationError", message: "Failed to convert value" },
  },
};

async function connected(t) {
  const state = { failing: undefined, body: undefined, writes: [] };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const path = new URL(url).pathname;
    assert.equal(init.method, "PATCH", path);
    state.writes.push(path);
    return path.includes(`/items/${state.failing}/`)
      ? new Response(JSON.stringify(state.body), { status: 400, headers: { "content-type": "application/json" } })
      : Response.json({ id: 1, title: "Item" });
  });
  const { server } = buildServer({ apiKey: "test-api-key", serverURL: "https://example.test", mode: "all", scopes: ["read", "write"] });
  const client = new Client({ name: "workflow-api-errors", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => server, { transport: serverTransport, legacy: "reject" });
  t.after(() => handle.close());
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  const outputSchema = new AjvJsonSchemaValidator().getValidator(tools.find(tool => tool.name === execute).outputSchema);
  return { client, state, outputSchema };
}

const apiDetail = error => Object.fromEntries(["status", "code", "label", "violations"].filter(key => key in error).map(key => [key, error[key]]));
const receipt = (itemId, index, status, rest) => ({
  operation: "items.updateFields", index, status, attempted: status !== "planned", mayHaveCommitted: false,
  phase: status === "completed" ? "completed" : status === "failed" ? "response" : "preflight",
  targetIds: { ...board, itemId }, ...rest,
});

for (const [shape, reply] of Object.entries(replies)) {
  test(`a bulk workflow stopped by a ${shape} error carries the API detail of the failed receipt`, async t => {
    const { client, state, outputSchema } = await connected(t);
    state.body = reply.body;

    state.failing = "101";
    const raw = await client.callTool({ name: "plaky_update_item_fields", arguments: { ...board, itemId: "101", body: { "status-1": "Done" } } });
    assert.equal(raw.isError, true);
    assert.deepEqual(apiDetail(raw.structuredContent.error), reply.detail);

    for (const [workflowId, itemIds, failing] of [
      ["items.updateFields", ["101"], "101"],
      ["items.updateFields", ["101", "102", "103"], "101"],
      ["items.bulkUpdate", ["101", "102", "103"], "102"],
      ["items.bulkUpdate", ["101", "102", "103"], "103"],
    ]) {
      const label = `${workflowId} ${itemIds.join(",")} failing ${failing}`;
      const failedIndex = itemIds.indexOf(failing);
      state.failing = failing;
      state.writes.length = 0;
      const result = await client.callTool({ name: execute, arguments: { workflowId, dryRun: false,
        input: { ...board, updates: itemIds.map(itemId => ({ itemId, body: { "status-1": "Done" } })) } } });
      assert.equal(result.isError, true, label);
      const { error } = result.structuredContent;

      // The same four values as the raw tool, for the one receipt that is neither completed nor planned.
      assert.deepEqual(apiDetail(error), reply.detail, label);
      assert.deepEqual(error.receipts, itemIds.map((itemId, index) =>
        index < failedIndex ? receipt(itemId, index, "completed")
          : index === failedIndex ? receipt(itemId, index, "failed", { error: reply.summary })
            : receipt(itemId, index, "planned")), label);
      assert.deepEqual(error, {
        category: "plaky", name: "PlakyPartialMutationError", message: "Bulk item update did not complete.", retryable: false,
        ...reply.detail, attempted: true, mayHaveCommitted: false, phase: "response", receipts: error.receipts,
      }, label);
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, label);
      assert.equal(outputSchema(result.structuredContent).valid, true, label);
      assert.ok(!JSON.stringify(result).includes(secret), label);
      // The batch stopped at the failure: nothing after it was sent.
      assert.deepEqual(state.writes, itemIds.slice(0, failedIndex + 1).map(itemId => `/v1/public/spaces/1/boards/2/items/${itemId}/fields`), label);
    }
  });
}

test("a bulk workflow stopped by a transport failure carries no API detail", async t => {
  const { client, state } = await connected(t);
  t.mock.method(globalThis, "fetch", async url => {
    state.writes.push(new URL(url).pathname);
    throw new TypeError("fetch failed");
  });
  const result = await client.callTool({ name: execute, arguments: { workflowId: "items.bulkUpdate", dryRun: false,
    input: { ...board, updates: ["101", "102"].map(itemId => ({ itemId, body: { "status-1": "Done" } })) } } });
  const { error } = result.structuredContent;
  assert.deepEqual(apiDetail(error), {});
  assert.deepEqual([error.name, error.mayHaveCommitted, error.receipts.map(entry => entry.status)],
    ["PlakyPartialMutationError", true, ["ambiguous", "planned"]]);
  assert.equal(state.writes.length, 1);
});
