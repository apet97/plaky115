import assert from "node:assert/strict";
import { test } from "node:test";
import metadata from "../../openapi/plaky115-operation-metadata.json" with { type: "json" };
import { docsIndex } from "../esm/runtime/docs-index.js";
import { rawTools } from "../esm/tools/raw/index.js";

const byName = new Map(rawTools.map((tool) => [tool.name, tool]));
const operations = new Map(metadata.operations.map((operation) => [operation.mcpName, operation]));

test("destructiveHint is false only for additive raw tools and the destructive scope stays on six", () => {
  const additive = ["plaky_create_item", "plaky_create_item_comment", "plaky_create_item_group", "plaky_upload_item_file"];
  const guarded = [
    "plaky_archive_item_group", "plaky_delete_item", "plaky_delete_item_comment",
    "plaky_delete_item_file", "plaky_delete_item_group", "plaky_override_subscriptions",
  ];
  const writes = rawTools.filter((tool) => !tool.annotations.readOnlyHint);
  assert.equal(writes.length, 17);
  assert.deepEqual(writes.filter((tool) => !tool.annotations.destructiveHint).map((tool) => tool.name).sort(), additive);
  assert.deepEqual(rawTools.filter((tool) => tool.scopes.includes("destructive")).map((tool) => tool.name).sort(), guarded);
  for (const name of guarded) assert.equal(operations.get(name).confirmation, "destructive", name);
  for (const tool of rawTools) {
    if (tool.annotations.readOnlyHint) assert.equal(tool.annotations.destructiveHint, false, tool.name);
    if (!guarded.includes(tool.name)) assert.equal(operations.get(tool.name).confirmation, "none", tool.name);
  }
  assert.equal(byName.get("plaky_move_item_to_group").annotations.idempotentHint, true);
});

test("each raw tool description carries the operation description from metadata", () => {
  assert.equal(operations.size, 35);
  for (const [name, operation] of operations) {
    assert.ok(byName.get(name).description.startsWith(operation.description), name);
  }
  assert.match(byName.get("plaky_delete_item_group").description, /every item in it/);
  assert.match(byName.get("plaky_archive_item_group").description, /no public unarchive/);
  assert.match(byName.get("plaky_override_subscriptions").description, /Empty arrays remove everyone/);
  assert.match(byName.get("plaky_update_item_field").description, /\{"value": null\} clears it/);
});

test("each operation docs entry carries the same description beside its summary", () => {
  for (const operation of operations.values()) {
    const entry = docsIndex.find((candidate) => candidate.id === `op:${operation.operationId}`);
    assert.ok(entry.text.startsWith(`${operation.summary}\n${operation.description}\nPath: `), operation.operationId);
  }
});
