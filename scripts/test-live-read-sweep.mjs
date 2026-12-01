import assert from "node:assert/strict";
import expectedContract from "../openapi/plaky115-expected-operations.json" with { type: "json" };
import { test } from "node:test";
import { buildReadOperations, callSdkRead, discover, runSurface, validateSurfaceCoverage } from "./live-read-sweep.mjs";
import { parseLiveJSON, readBoundedLiveText } from "./live/http.mjs";

test("live response parsing preserves unsafe integer IDs and bounds streamed bodies", async () => {
  assert.deepEqual(
    parseLiveJSON('{"safe":9007199254740991,"large":9223372036854775807,"nested":[-9223372036854775808]}'),
    { safe: 9007199254740991, large: "9223372036854775807", nested: ["-9223372036854775808"] },
  );
  await assert.rejects(readBoundedLiveText(new Response("12345"), 4), /exceeds 4 bytes/);
});

test("read sweep covers all 18 documented GET operations and cannot construct writes", () => {
  const ids = { spaceId: "1", boardId: "2", itemGroupId: "3", itemId: "4", itemFileId: "5", teamId: "6" };
  const operations = buildReadOperations(ids);
  const expected = expectedContract.operations.filter(({ method }) => method === "GET")
    .map(({ operationId, path }) => [operationId, path.replace(/\{([^}]+)\}/g, (_, name) => ids[name])]);
  assert.deepEqual(operations.map(({ operationId, path }) => [operationId, path]).sort(), expected.sort());
  assert.equal(operations.length, 18);
  assert.ok(operations.every((operation) => operation.method === "GET" && operation.path.startsWith("/v1/public/")));
  assert.ok(operations.every((operation) => !operation.path.includes("/workspaces/")));
});

test("signed download details and workspace data never enter emitted records", async () => {
  const output = [];
  const records = await runSurface("api", [{ operationId: "getItemFileDownload", method: "GET", path: "/v1/public/file/download", signed: true }], async () => ({
    status: 200,
    data: { url: "https://signed.invalid/secret", expiresInSeconds: 60, title: "private" },
  }), (line) => output.push(line));
  assert.equal(records[0].status, "PASS");
  assert.doesNotMatch(output.join("\n"), /signed|secret|private|url/i);
});

test("missing file prerequisites are explicit skips with zero calls", async () => {
  const operations = buildReadOperations({ spaceId: "1", boardId: "2", itemId: "3" }).filter((operation) => operation.operationId.startsWith("getItemFile"));
  let calls = 0;
  const records = await runSurface("sdk", operations, async () => { calls++; }, () => {});
  assert.equal(calls, 0);
  assert.ok(records.every((record) => record.status === "SKIP_PREREQUISITE"));
});

test("coverage accepts only complete success or the exact two file skips", () => {
  const pass = buildReadOperations({ spaceId: "1", boardId: "2", itemGroupId: "3", itemId: "4", itemFileId: "5", teamId: "6" })
    .map(({ operationId }) => ({ operationId, status: "PASS" }));
  assert.equal(validateSurfaceCoverage(pass).length, 18);

  const noFile = pass.map((record) => ["getItemFile", "getItemFileDownload"].includes(record.operationId)
    ? { ...record, status: "SKIP_PREREQUISITE" }
    : record.operationId === "listItemFiles" ? { ...record, itemCount: 0 } : record);
  assert.throws(() => validateSurfaceCoverage(noFile.map(r => r.operationId === "listItemFiles" ? { ...r, itemCount: 1 } : r)), /empty file list/);
  assert.equal(validateSurfaceCoverage(noFile).length, 18);
  assert.throws(() => validateSurfaceCoverage(noFile.map((record) => record.operationId === "getItem" ? { ...record, status: "SKIP_PREREQUISITE" } : record)), /skip only/);
  assert.throws(() => validateSurfaceCoverage([pass[1], ...pass.slice(1)]), /exactly once/);
  assert.throws(() => validateSurfaceCoverage([{ operationId: "unknown", status: "PASS" }, ...pass.slice(1)]), /exactly once/);
  assert.throws(() => validateSurfaceCoverage(pass.slice(1)), /all 18/);
  assert.throws(() => validateSurfaceCoverage(pass.map((record, index) => index === 0 ? { ...record, status: "FAIL" } : record)), /failed/);
});

test("signed download metadata rejects insecure URLs and invalid expiry values", async () => {
  for (const data of [
    { url: "http://signed.invalid/secret", expiresInSeconds: 60 },
    { url: "https://signed.invalid/secret", expiresInSeconds: "9223372036854775808" },
    { url: "https://signed.invalid/secret", expiresInSeconds: Number.NaN },
  ]) {
    const records = await runSurface("api", [{ operationId: "getItemFileDownload", method: "GET", path: "/v1/public/file/download", signed: true }], async () => ({ status: 200, data }), () => {});
    assert.equal(records[0].status, "FAIL");
  }
});

test("discovery preserves zero IDs and rejects malformed successful responses", async () => {
  const ids = await discover(async op => ({ status: 200, data: op.operationId === "listItemFiles" ? [{ id: 0 }] : { data: [{ id: 0 }], hasMore: false } }), {});
  assert.deepEqual(Object.values(ids), Array(6).fill("0"));
  assert.ok(buildReadOperations(ids).every(op => op.path));
  for (const [operationId, value] of [["getBoard", null], ["getItem", { id: {} }], ["listItemFiles", [null]], ["listItems", { data: [] }], ["listItemFiles", { data: [] }], ["getSubscriptions", { users: 42 }]]) {
    const [record] = await runSurface("api", [{ operationId, path: "/" }], async () => ({ status: 200, data: value }), () => {});
    assert.equal(record.status, "FAIL");
  }
});

test("read validation accepts live-observed dependency fields, unedited comments and undescribed files", async () => {
  const responses = {
    listItems: { data: [{ id: 1, fields: [{ key: "dependency-1", title: "Blocked by", type: "DEPENDENCY", value: null }] }], hasMore: false },
    listItemComments: [{ id: 2, content: "Unedited", createdAt: "2026-11-29T00:00:00Z", updatedAt: null }],
    listItemFiles: [{ id: 3, name: "notes.txt", description: null }],
    getItemFile: { id: 3, name: "notes.txt", description: null },
  };
  const records = await runSurface("api", Object.keys(responses).map(operationId => ({ operationId, path: "/" })),
    async ({ operationId }) => ({ status: 200, data: responses[operationId] }), () => {});
  assert.deepEqual(records.map(({ status }) => status), Array(4).fill("PASS"));
});

test("all eighteen SDK probes use their public resource methods", async () => {
  const calls = [];
  const client = new Proxy({}, { get: (_, resource) => new Proxy({}, { get: (_, method) => params => {
    calls.push([resource, method, params]);
    return resource === "comments" ? { data: [] } : {};
  } }) });
  const ids = { spaceId: 0, boardId: 1, itemGroupId: 2, itemId: 3, itemFileId: 4, teamId: 5 };
  for (const op of buildReadOperations(ids)) await callSdkRead(client, op);
  assert.deepEqual(calls.map(([r, m]) => `${r}.${m}`).sort(), [
    "boards.get", "boards.list", "comments.list", "itemFiles.get", "itemFiles.getDownload", "itemFiles.list", "itemGroups.get", "itemGroups.list",
    "items.get", "items.getSubscriptions", "items.list", "items.listSubitems", "spaces.get", "spaces.list", "teams.get", "teams.list", "users.list", "users.me",
  ]);
});
