import assert from "node:assert/strict";
import { test } from "node:test";
import { compactByKind, structuredForMcp, compactWorkspace, McpResponseLimitError, MAX_MCP_RAW_BYTES } from "../esm/runtime/compaction.js";
import { PlakyResponseContractError } from "plaky115";

test("compactByKind preserves paged data for typed lists", () => {
  const compacted = compactByKind(
    { data: [{ id: 1, title: "A", group: { id: "9", title: "Doing" }, ignored: true }], hasMore: false },
    "item",
  );

  assert.deepEqual(compacted, {
    data: [{ id: 1, title: "A", group: { id: "9", title: "Doing" } }],
    hasMore: false,
  });
});

test("compactByKind rejects malformed paged success envelopes", () => {
  for (const value of [
    { data: [], hasMore: true },
    { data: null, hasMore: false },
    { data: [] },
    { data: [], hasMore: "false" },
  ]) {
    assert.throws(
      () => compactByKind(value, "item"),
      (error) => error instanceof PlakyResponseContractError,
    );
  }
});

test("compactByKind keeps the comment body and author id (content/createdBy)", () => {
  const compacted = compactByKind(
    { id: 42, content: "Looks good", text: "Looks good", createdAt: "t", createdBy: 7, deleted: false },
    "comment",
  );
  assert.deepEqual(compacted, { id: 42, content: "Looks good", text: "Looks good", createdAt: "t", createdBy: 7 });
});

test("a compact result has the properties of its kind and no other", () => {
  const properties = {
    item: ["id", "title", "group", "archived", "deleted"],
    comment: ["id", "content", "text", "createdAt", "createdBy", "author"],
    itemGroup: ["id", "title", "color", "ranking"],
    itemFile: ["id", "name", "description", "size", "extension", "fileType", "uploadedBy", "createdAt"],
    downloadLink: ["url", "expiresInSeconds"],
    user: ["id", "name", "email", "type", "status"],
    team: ["id", "title", "allUsersTeam"],
  };
  const every = [...new Set(Object.values(properties).flat()), "fields", "members", "photoUrl"];
  const full = Object.fromEntries(every.map((name) => [name, `the ${name}`]));
  for (const [kind, names] of Object.entries(properties)) {
    assert.deepEqual(compactByKind(full, kind), Object.fromEntries(names.map((name) => [name, `the ${name}`])), kind);
    assert.deepEqual(compactByKind({ ignored: 1 }, kind), {}, kind);
  }
});

test("compactByKind normalizes a bare comment array into a paged shape with bodies preserved", () => {
  const compacted = compactByKind(
    [
      { id: 1, content: "first", createdAt: "a", createdBy: 7 },
      { id: 2, content: "second", createdAt: "b", createdBy: 8 },
    ],
    "comment",
  );
  assert.deepEqual(compacted, {
    data: [
      { id: 1, content: "first", createdAt: "a", createdBy: 7 },
      { id: 2, content: "second", createdAt: "b", createdBy: 8 },
    ],
    hasMore: false,
  });
});

test("compactByKind leaves a reactions keyed-map untouched under raw", () => {
  const reactions = { "1f44d": [{ userId: 7, reactedAt: "t" }] };
  assert.deepEqual(compactByKind(reactions, "raw"), reactions);
});

test("structuredForMcp wraps primitives and redacts secret-shaped values", () => {
  const token = "plk_" + "TEST_SECRET-ABC123";

  assert.deepEqual(structuredForMcp("plain"), { value: "plain" });
  assert.deepEqual(structuredForMcp({ message: `echo ${token}` }), { message: "echo [REDACTED_PLAKY_API_KEY]" });
});

test("compactByKind uses the exact Item Group fields for single and paged results", () => {
  const group = { id: 5, title: "Doing", color: "#123456", ranking: "m", fields: ["not-a-board"] };
  assert.deepEqual(compactByKind(group, "itemGroup"), {
    id: 5,
    title: "Doing",
    color: "#123456",
    ranking: "m",
  });
  assert.deepEqual(compactByKind({ data: [group], hasMore: true }, "itemGroup"), {
    data: [{ id: 5, title: "Doing", color: "#123456", ranking: "m" }],
    hasMore: true,
  });
});

test("compactByKind uses the exact Item file fields", () => {
  const file = {
    id: 6,
    name: "report.pdf",
    description: "Quarterly report",
    size: 123,
    extension: "pdf",
    fileType: "PDF",
    uploadedBy: 7,
    createdAt: "2026-07-26T00:00:00Z",
    title: "not-an-item",
  };
  assert.deepEqual(compactByKind(file, "itemFile"), {
    id: 6,
    name: "report.pdf",
    description: "Quarterly report",
    size: 123,
    extension: "pdf",
    fileType: "PDF",
    uploadedBy: 7,
    createdAt: "2026-07-26T00:00:00Z",
  });
});

test("compactByKind preserves download URL and expiry only", () => {
  const url = "https://download.example.test/signed?opaque=abc";
  assert.deepEqual(compactByKind({ url, expiresInSeconds: 120, ignored: true }, "downloadLink"), {
    url,
    expiresInSeconds: 120,
  });
});

test("compactByKind normalizes a bare Item file array only at the MCP boundary", () => {
  assert.deepEqual(compactByKind([{ id: 1, name: "one.txt" }], "itemFile"), {
    data: [{ id: 1, name: "one.txt" }],
    hasMore: false,
  });
});

test("includeRaw appears once on a list and not recursively on its elements", () => {
  const raw = { data: [{ id: 1, name: "one.txt", ignored: true }], hasMore: false };
  const compacted = compactByKind(raw, "itemFile", { includeRaw: true });
  assert.deepEqual(compacted, {
    data: [{ id: 1, name: "one.txt" }],
    hasMore: false,
    raw,
  });
  assert.equal("raw" in compacted.data[0], false);
});

test("new compactors tolerate missing fields and centralized serialization redacts API keys", () => {
  const token = "plk_" + "TEST_SECRET-ABC123";
  assert.deepEqual(compactByKind({}, "itemGroup"), {});
  assert.deepEqual(compactByKind(null, "itemFile"), {});
  assert.deepEqual(compactByKind({}, "downloadLink"), {});
  assert.deepEqual(structuredForMcp({ file: compactByKind({ name: token }, "itemFile") }), { file: { name: "[REDACTED_PLAKY_API_KEY]" } });
});

test("workspace compaction keeps IDs, titles, and board counts without raw payloads", () => {
  assert.deepEqual(compactWorkspace([
    { id: 1, title: "Ops", boards: [{ id: 11, title: "Roadmap", fields: [{ key: "secret" }] }] },
  ]), {
    data: [{ id: 1, title: "Ops", boardCount: 1, boards: [{ id: 11, title: "Roadmap", fieldCount: 1, groupCount: 0 }] }],
    complete: true,
    truncated: false,
  });
});

test("detailed compacted lists preserve completeness and exact continuation", () => {
  assert.deepEqual(compactByKind({
    data: [{ id: 1, title: "A", ignored: true }],
    scanned: 1,
    matched: 1,
    complete: false,
    truncated: true,
    continuation: { page: 2, index: 0 },
  }, "item"), {
    data: [{ id: 1, title: "A" }],
    scanned: 1,
    matched: 1,
    complete: false,
    truncated: true,
    continuation: { page: 2, index: 0 },
  });
});

test("raw and structured MCP response bounds fail closed", () => {
  const raw = { payload: "x".repeat(MAX_MCP_RAW_BYTES + 1) };
  assert.deepEqual(compactByKind(raw, "item", { includeRaw: true }), { rawOmitted: true });
  assert.throws(() => structuredForMcp({ payload: "x".repeat(1_048_577) }), (error) => error instanceof McpResponseLimitError);
});
