import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertBareFileList,
  assertVoidResult,
  createFixtureFormData,
  createTextFixture,
  normalizePlakyBaseURL,
  summarizeDownloadLink,
} from "./live-workspace-sweep.mjs";
import { redact } from "./live/safe-output.mjs";

const liveSweep = ["live-workspace-sweep.mjs", "lib/mcp-protocol.mjs", "live/cleanup.mjs", "live/contracts.mjs", "live/mutation-budget.mjs", "live/safe-output.mjs"]
  .map((path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"))
  .join("\n");
const liveWorkflow = readFileSync(fileURLToPath(new URL("../.github/workflows/live.yml", import.meta.url)), "utf8");
const corpus = JSON.parse(
  readFileSync(fileURLToPath(new URL("../test/fixtures/security/plaky-api-key-cases.json", import.meta.url)), "utf8"),
);

test("live sweep fails enabled SDK CLI and MCP sections instead of skipping missing builds", () => {
  assert.doesNotMatch(liveSweep, /record\("sdk", "skipped — sdk build missing/);
  assert.doesNotMatch(liveSweep, /record\("cli", "skipped — could not build CLI/);
  assert.doesNotMatch(liveSweep, /record\("mcp", "skipped — bin\/mcp-server\.js missing/);
  assert.match(liveSweep, /throw new Error\("SDK build missing/);
  assert.match(liveSweep, /throw new Error\("CLI build failed/);
  assert.match(liveSweep, /throw new Error\("MCP server bin missing/);
});

test("live sweep cleanup scans every family and fails after a final rescan", () => {
  assert.match(liveSweep, /const order = \["comments", "files", "items", "groups"\]/);
  assert.match(liveSweep, /discovery scan/);
  assert.match(liveSweep, /final rescan/);
  assert.match(liveSweep, /throw new AggregateError/);
  assert.match(liveSweep, /function listAllComments/);
  assert.match(liveSweep, /function listAllFiles/);
  assert.match(liveSweep, /function listAllItems/);
  assert.match(liveSweep, /function listAllGroups/);
  assert.match(liveSweep, /page=\$\{page\}&pageSize=200/);
});

test("live sweep fails when CLI probes fail and always rebuilds the CLI", () => {
  assert.doesNotMatch(liveSweep, /if \(existsSync\(bin\)\) return bin;/);
  assert.match(liveSweep, /throw new Error\(`CLI \$\{args\.join\(" "\)\} failed:/);
  assert.match(liveSweep, /throw new Error\("cli item create response is missing an ID"\)/);
  assert.match(liveSweep, /execFile\(bin, \["--server-url", baseURL, \.\.\.args\]/);
  assert.match(liveSweep, /record\("cli", "comments-thread", await runCLI/);
  assert.match(liveSweep, /record\("cli", "reactions-replace --dry-run", await runCLI/);
});

test("live sweep reads structured MCP responses before text JSON fallback", () => {
  assert.match(liveSweep, /if \(response\.structuredContent\) return response\.structuredContent;/);
  assert.match(liveSweep, /Array\.isArray\(docs\?\.hits\) \? docs\.hits\.length : undefined/);
});

test("live sweep validates sensitive MCP output in memory and never records its URL", () => {
  assert.match(liveSweep, /summarizeDownloadLink\(download\)/);
  assert.match(liveSweep, /await client\.callTool\(/);
  assert.match(liveSweep, /InMemoryTransport\.createLinkedPair\(\)/);
  assert.doesNotMatch(liveSweep, /tool\.handler\(|skipped — .*SPACE_ID/);
  assert.match(liveSweep, /new URL\(value\.url\)/);
  assert.match(liveSweep, /urlPresent: true/);
  assert.match(liveSweep, /expiresInSeconds: value\.expiresInSeconds/);
  assert.doesNotMatch(liveSweep, /record\([^\n]*value\.url/);
  assert.doesNotMatch(liveSweep, /summary\.push\([^\n]*value\.url/);
});

test("live sweep redaction follows the shared split-literal corpus", () => {
  for (const entry of corpus.cases) {
    assert.equal(redact(entry.inputParts.join("")), entry.expectedParts.join(""), entry.name);
  }
});

test("live sweep uses one UUID-scoped marker and never broad smoke ownership", () => {
  assert.match(liveSweep, /randomUUID\(\)/);
  assert.match(liveSweep, /smoke:plaky115:\$\{uuid\}:/);
  assert.match(liveSweep, /createArtifactLedger\(runMarker\)/);
  assert.doesNotMatch(liveSweep, /startsWith\("smoke:"\)/);
});

test("live workflow serializes runs per target without cancelling cleanup", () => {
  assert.match(liveWorkflow, /concurrency:/);
  assert.match(liveWorkflow, /space_id/);
  assert.match(liveWorkflow, /board_id/);
  assert.match(liveWorkflow, /cancel-in-progress:\s*false/);
  assert.match(liveWorkflow, /allow_archive/);
  assert.match(liveWorkflow, /PLAKY115_SMOKE_ALLOW_ARCHIVE/);
  assert.doesNotMatch(liveWorkflow, /upload-artifact|raw response|response bod(?:y|ies)/i);
});

test("live sweep completes strict preflight before registering mutation sections", () => {
  const preflight = liveSweep.indexOf("await preflightLiveSweep");
  assert.ok(preflight >= 0);
  for (const mutation of ["await directAPISweep()", "await sdkSweep()", "await cliSweep()", "await mcpSweep()"]) {
    assert.ok(liveSweep.indexOf(mutation) > preflight, `${mutation} must follow preflight`);
  }
  assert.match(liveSweep, /createCleanupCoordinator/);
  assert.match(liveSweep, /createShutdownCoordinator/);
  assert.doesNotMatch(liveSweep, /console\.(?:log|error)\([^\n]*(?:err\.stack|JSON\.stringify\(parsed\)|r\.stderr)/);
});

test("live sweep covers item groups and item files on every surface", () => {
  for (const surface of ["api", "sdk", "cli", "mcp"]) {
    for (const operation of ["list", "get", "create", "update", "archive", "delete"]) {
      assert.match(liveSweep, new RegExp(`record\\(\"${surface}\", \"itemGroups\\.${operation}`));
    }
    for (const operation of ["upload", "list", "get", "download", "update", "delete"]) {
      assert.match(liveSweep, new RegExp(`record\\(\"${surface}\", \"itemFiles\\.${operation}`));
    }
  }
  assert.match(liveSweep, /PLAKY115_SMOKE_ALLOW_ARCHIVE/);
  assert.match(liveSweep, /FormData/);
  assert.match(liveSweep, /fileBase64/);
  assert.match(liveSweep, /--file", "-"/);
});

test("all surfaces move and replace subscribers on run-owned items before group deletion", () => {
  for (const surface of ["api", "sdk", "cli", "mcp"]) {
    const probe = liveSweep.indexOf(`await probeItemWorkflows("${surface}", itemId, groupId`);
    const created = liveSweep.indexOf(`record("${surface}", "itemGroups.create"`);
    const deleted = liveSweep.indexOf(`record("${surface}", "itemGroups.delete"`);
    assert.ok(created >= 0 && created < probe && probe < deleted, surface);
  }
  for (const operation of ["moveItemToGroup", "overrideSubscriptions"]) {
    assert.ok(liveSweep.includes(`attemptProbeMutation("${operation}", itemId`));
  }
  assert.match(liveSweep, /entry\.id === String\(id\).*isOwnedArtifact\(entry, runMarker\)/);
  assert.match(liveSweep, /"plaky_execute_mutation_workflow", \{ workflowId, input, dryRun: false \}/);
  for (const workflow of ["items.getSubscriptions", "boards.describe", "items.get"]) {
    assert.ok(liveSweep.includes(`"plaky_execute_read_workflow", { workflowId: "${workflow}"`), workflow);
  }
  assert.match(liveSweep, /"doctor", "--check", "--format", "json"/);
});

test("every surface probes field, comment and reaction writes on its run-owned item before deleting it", () => {
  for (const [surface, section] of [["api", "directAPI"], ["sdk", "sdk"], ["cli", "cli"], ["mcp", "mcp"]]) {
    assert.equal(liveSweep.split(`await probeItemWrites("${surface}", itemId, commentId, {`).length, 2, surface);
    const writes = liveSweep.indexOf(`await ${section}ItemWriteSweep(`);
    const deletion = liveSweep.indexOf(`await ${section}ItemGroupSweep(`);
    assert.ok(writes >= 0 && writes < deletion, surface);
  }
  for (const [family, id] of [
    ["updateItemField", "itemId"], ["updateItemFields", "itemId"], ["updateItemFieldsRejected", "itemId"],
    ["updateItemFieldsCurated", "itemId"], ["updateItemComment", "commentId"],
    ["replaceCommentReactionsSet", "commentId"], ["replaceCommentReactionsClear", "commentId"], ["comments", "commentId"],
  ]) {
    assert.match(liveSweep, new RegExp(`attemptProbeMutation\\(\\s*"${family}", ${id},`), family);
  }
  for (const operation of [
    "updateItemField", "updateItemFields", "updateItemFields.rejected",
    "updateItemComment", "replaceCommentReactions", "deleteItemComment",
  ]) {
    assert.ok(liveSweep.includes(`record(surface, "${operation}", {`), operation);
  }
  assert.match(liveSweep, /for \(const type of \["NUMBER", "STRING", "RICH_TEXT"\]\)/);
  assert.match(liveSweep, /adapter\.updateField\(field\.key, \{ value: first \}\)/);
  assert.match(liveSweep, /record\(surface, operation, \{\}, SKIP_PREREQUISITE\)/);
  assert.match(liveSweep, /else if \(probeField\.key !== field\?\.key\) throw new Error\(/);
  assert.match(liveSweep, /adapter\.replaceReactions\(\[\{ value: "1f44d" \}\]\)/);
  assert.match(liveSweep, /adapter\.replaceReactions\(\[\]\)/);
  assert.match(liveSweep, /error instanceof sdk\.PlakyApiError && error\.status === 400/);
  assert.match(liveSweep, /result\.status === 0 \|\| failure\?\.category !== "api" \|\| failure\.status !== 400/);
  assert.match(liveSweep, /result\.isError !== true \|\| failure\?\.status !== 400 \|\| failure\.retryable !== false \|\| failure\.attempted !== true/);
});

test("the MCP write probe reads through raw tools and keeps one direct read for an oversize board", () => {
  const section = liveSweep.slice(liveSweep.indexOf("async function mcpItemWriteSweep("), liveSweep.indexOf("async function mcpItemFileSweep("));
  assert.match(section, /"plaky_get_board", \{ spaceId, boardId, includeRaw: true \}/);
  assert.match(section, /"plaky_get_item", \{ \.\.\.item, includeRaw: true \}/);
  assert.match(section, /invokeMcpTool\(client, tool, \{ \.\.\.item, \.\.\.input, includeRaw: true \}\)/);
  assert.match(section, /invokeMcpTool\(client, tool, \{ \.\.\.comment, body: \{ text \}, includeRaw: true \}\)/);
  assert.match(section, /"plaky_list_item_comments", \{ \.\.\.item, includeRaw: true \}/);
  assert.equal(section.split("api(").length, 2);
  assert.match(section, /if \(board\?\.rawOmitted === true\) \{[\s\S]{0,260}?\{ rawOmitted: true \}, SKIP_UNSUPPORTED\);\s*return \(await api\("GET", boardPath\)\)\?\.fields;/);
  assert.ok(!liveSweep.includes("observesCommentUpdatedAt"));
});

test("SDK, CLI and MCP follow a curated dry run with exactly one explicit execution", () => {
  assert.match(liveSweep, /if \(String\(method\)\.toUpperCase\(\) !== "GET"\) writeDispatches\+\+;/);
  assert.match(liveSweep, /preview: \(body\) => bulkUpdate\(body, true, "planned", 0\)/);
  assert.match(liveSweep, /execute: \(body\) => bulkUpdate\(body, false, "completed", 1\)/);
  assert.match(liveSweep, /return bulkUpdate\(\["--dry-run"\], "dry-run", false\)/);
  assert.match(liveSweep, /return bulkUpdate\(\["--requests-per-minute", "600"\], "completed", true\)/);
  assert.match(liveSweep, /\["comments-add", "--space-id", spaceId, "--board-id", boardId, "--item-id", String\(itemId\), "--text", content\]/);
  assert.match(liveSweep, /\["reactions-replace", \.\.\.item, "--comment-id", String\(commentId\), "--body", body\]/);
  assert.match(liveSweep, /"plaky_plan_mutation", \{\s*workflowId, input: \{ spaceId, boardId, updates: \[\{ itemId, body \}\] \},/);
  assert.match(liveSweep, /"plaky_execute_mutation_workflow", \{ workflowId, input: plannedInput \}/);
  assert.match(liveSweep, /if \(writes !== 0\) throw new Error\("mcp items\.updateFields dry run dispatched a write"\)/);
  assert.match(liveSweep, /workflowId, input: plannedInput, dryRun: false,/);
  assert.match(liveSweep, /mode: "all", scopes: \["read", "write", "destructive"\] \}/);
});

test("archive probes create groups with the live-required color and ranking", () => {
  assert.match(
    liveSweep,
    /archiveGroup = await api\("POST", path, \{ title: archiveTitle, color: "#3366FF", ranking: "0\|hzzzzz:" \}\)/,
  );
  assert.match(
    liveSweep,
    /archiveGroup = await client\.itemGroups\.create\(\{ \.\.\.scope, body: \{ title: archiveTitle, color: "#3366FF", ranking: "0\|hzzzzz:" \} \}\)/,
  );
  assert.match(
    liveSweep,
    /"item-groups-create", \.\.\.base, "--title", archiveTitle, "--color", "#3366FF", "--ranking", "0\|hzzzzz:"/,
  );
  assert.match(
    liveSweep,
    /"plaky_create_item_group", \{ \.\.\.scope, body: \{ title: archiveTitle, color: "#3366FF", ranking: "0\|hzzzzz:" \} \}/,
  );
});

test("live workflow injects the approved environment credential and tenant URL", () => {
  assert.match(liveWorkflow, /^    environment: live-read$/m);
  assert.match(liveWorkflow, /^          PLAKY115_API_KEY: \$\{\{ secrets\.PLAKY115_READ_API_KEY \}\}$/m);
  assert.match(liveWorkflow, /^          PLAKY115_BASE_URL: \$\{\{ vars\.PLAKY115_BASE_URL \}\}$/m);
  assert.doesNotMatch(liveWorkflow, /secrets\.PLAKY115_API_KEY/);
});

test("CLI raw deletes request machine-readable void receipts", () => {
  const deletes = liveSweep.match(/\["raw", "delete-item-group", \.\.\.base,[^\n]+"--confirm", "--json"\]/g) ?? [];
  assert.equal(deletes.length, 2);
  assert.match(
    liveSweep,
    /\["raw", "delete-item-file", \.\.\.base,[^\n]+"--confirm", "--json"\]/,
  );
});

test("live sweep helpers enforce multipart, void, array, and sensitive-output contracts", () => {
  const fixture = createTextFixture("smoke:plaky115:00000000-0000-4000-8000-000000000000:", "mock");
  assert.equal(fixture.contentType, "text/plain");
  assert.equal(new TextDecoder().decode(fixture.bytes), "live fixture for mock");
  assert.ok(fixture.fileName.startsWith("smoke:plaky115:"));
  const multipart = createFixtureFormData(fixture);
  const part = multipart.get("file");
  assert.ok(part instanceof Blob);
  assert.equal(part.name, fixture.fileName);
  assert.equal(part.type, fixture.contentType);
  assert.equal(part.size, fixture.bytes.byteLength);

  assert.deepEqual(assertBareFileList([], "mock list"), []);
  assert.throws(() => assertBareFileList({ data: [] }, "mock list"), /bare array/);
  assert.equal(assertVoidResult(undefined, "mock delete"), undefined);
  assert.throws(() => assertVoidResult({ ok: true }, "mock delete"), /void response/);

  assert.deepEqual(
    summarizeDownloadLink({ url: "https://download.example.invalid/signed", expiresInSeconds: 60 }),
    { urlPresent: true, expiresInSeconds: 60 },
  );
  assert.throws(() => summarizeDownloadLink({ url: "", expiresInSeconds: 60 }), /non-empty HTTPS URL/);
  for (const expiry of [0, "60", "9223372036854775807", undefined]) {
    assert.equal(summarizeDownloadLink({ url: "https://example.invalid", expiresInSeconds: expiry }).expiresInSeconds, expiry);
  }
  for (const expiry of [null, -1, 1.5, "01", 2 ** 53, "9223372036854775808"]) {
    assert.throws(() => summarizeDownloadLink({ url: "https://example.invalid", expiresInSeconds: expiry }), /int64/);
  }
});

test("live sweep base URL accepts only credential-free HTTPS Plaky API hosts", () => {
  assert.equal(normalizePlakyBaseURL("https://account.api.plaky.com/"), "https://account.api.plaky.com");
  for (const value of ["http://api.plaky.com", "https://example.com", "https://user:pass@api.plaky.com", "https://api.plaky.com?token=x", "not-a-url"]) {
    assert.throws(() => normalizePlakyBaseURL(value), /PLAKY115_BASE_URL/);
  }
  assert.match(liveSweep, /redirect: "error"/);
});

test("live sweep never records download URLs or in-memory file contents", () => {
  assert.doesNotMatch(liveSweep, /record\([^\n]*(?:download\.url|fixture\.bytes|fileBase64)/);
  assert.doesNotMatch(liveSweep, /summary\.push\([^\n]*(?:download\.url|fixture\.bytes|fileBase64)/);
});
