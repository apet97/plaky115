import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const digest = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const jar = resolve(process.env.TLA2TOOLS_JAR ?? join(homedir(), ".cache/tla2tools/v1.7.4/tla2tools.jar"));
const jvm = ["-XX:+UseParallelGC", "-Xmx512m"];
const tlc = ["-cp", jar, "tlc2.TLC"];
const modules = ["MutationReceipts", "InstallerReplacement"];
const help = "Usage: node scripts/verify-formal.mjs [--models | --mutants | --traces | --help]";

function run(command, args, cwd = root, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(command + " terminated by " + result.signal);
  return { status: result.status, output: result.stdout + result.stderr };
}

function checked(command, args) {
  const result = run(command, args);
  if (result.status !== 0) throw new Error(command + " failed\n" + result.output);
  return result.output;
}

function verifyToolchain() {
  const hash = createHash("sha256").update(readFileSync(jar)).digest("hex");
  assert.equal(hash, digest, "tla2tools.jar SHA-256 mismatch");
  assert.match(checked("java", ["-version"]), /version "21[."]/);
  const version = run("java", [...jvm, ...tlc, "-help"]);
  assert.equal(version.status, 1, "Unexpected TLC 2.19 help status");
  assert.match(version.output, /Version 2\.19 of 08 August 2024/);
  console.log("Java 21, TLC 2.19, tla2tools.jar v1.7.4 SHA-256 verified");
}

function readModel(name, extension) {
  return readFileSync(join(root, "verification", "tla", name + "." + extension), "utf8");
}

// Every path a TLC process writes is inside its own run directory. TLC unpacks each standard module it parses
// to <java.io.tmpdir>/<Module>.tla and deletes that path when its JVM exits, so two TLC processes that share
// the host default delete each other's Naturals.tla ("Cannot find source file for module Naturals"). The JVM
// does not take java.io.tmpdir from TMPDIR on macOS or Linux, so the property is set for each run.
export function checkModel(name, config, source) {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-tlc-"));
  try {
    const scratch = join(dir, "java-tmp");
    mkdirSync(scratch);
    writeFileSync(join(dir, name + ".cfg"), config);
    writeFileSync(join(dir, name + ".tla"), source);
    const start = performance.now();
    const result = run("java", [...jvm, "-Djava.io.tmpdir=" + scratch, ...tlc, "-dfid", "100", "-workers", "1",
      "-seed", "1", "-fp", "0", "-metadir", join(dir, "states"), name], dir);
    const counts = [...result.output.matchAll(/^(\d+) states generated, (\d+) distinct states found\./gm)].at(-1);
    assert.ok(counts && Number(counts[2]) > 0, result.output);
    const summary = counts[1] + " generated, " + counts[2] + " distinct, " + Math.round(performance.now() - start) + " ms";
    return { ...result, summary };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function requireComplete(result) {
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Model checking completed\. No error has been found\./);
  assert.doesNotMatch(result.output, /^Error:|Starting level 100:/m);
}

export function requireViolation(result, expected) {
  assert.equal(result.status, 12, "Expected TLC safety violation exit 12\n" + result.output);
  const violations = [...result.output.matchAll(/^Error: Invariant (\w+) is violated\.$/gm)].map(hit => hit[1]);
  assert.deepEqual(violations, [expected], "Wrong TLC invariant: " + violations.join(", "));
  assert.match(result.output, /^State 2:/m, "TLC did not emit a counterexample");
}

function replaceOnce(text, from, to) {
  assert.equal(text.split(from).length, 2, "Model changed. Review mutation site: " + from);
  return text.replace(from, () => to);
}

function runBaselines(fullTrace) {
  const findings = [];
  for (const name of modules) {
    let config = readModel(name, "cfg");
    const source = readModel(name, "tla");
    for (;;) {
      const result = checkModel(name, config, source);
      if (result.status === 0) {
        requireComplete(result);
        const remaining = [...config.matchAll(/^INVARIANT (\w+)$/gm)].map(hit => hit[1]);
        console.log(name + " exhaustive, deadlock-free: " + result.summary + " [" + remaining.join(", ") + "]");
        break;
      }
      const violated = result.output.match(/^Error: Invariant (\w+) is violated\.$/m)?.[1];
      if (!violated) throw new Error(result.output);
      requireViolation(result, violated);
      console.error(name + " BASELINE VIOLATION " + violated + ": " + result.summary);
      if (fullTrace) console.error(result.output);
      findings.push(violated);
      config = replaceOnce(config, "INVARIANT " + violated + "\n", "");
    }
  }
  if (findings.length) throw new Error("Baseline violations: " + findings.join(", ") + ". Use --models for TLC counterexamples.");
}

const mutationControls = [
  ["SingleWriteDispatch", 'c.declared = "GET" /\\ c.effective = "GET" /\\ c.retries', "c.retries", "write retry enabled"],
  ["SingleWriteDispatch", "IF MethodAllowed(c.declared, m)", 'IF MethodAllowed(c.declared, m) \\/ (c.declared = "GET" /\\ m = "POST")', "GET to POST dispatched"],
  ...["SingleWriteDispatch", "ConfirmedEffectReported"].map(invariant => [invariant,
    "IF MethodAllowed(c.declared, m)", 'IF MethodAllowed(c.declared, m) \\/ (c.declared = "PATCH" /\\ m = "GET")',
    "bulk PATCH to GET dispatched"]),
  ["NoAttemptBeforeSend", "!.mayHaveCommitted = MayHaveCommitted(c)",
    "!.mayHaveCommitted = MayHaveCommitted(c) \\/ (c.dryRun /\\ c.resolverFailed)"],
  ["ConfirmedEffectReported", '!.outcome = "error", !.pc = "done", !.delivered = c.receipts',
    '!.outcome = "error", !.pc = "done", !.delivered = IF c.fault = "responseSize" THEN <<Empty,Empty>> ELSE c.receipts'],
  ["DryRunAndDeniedZeroWrites", 'c.dryRun -> "preview"', 'c.dryRun -> "mutate"'],
  ["AmbiguousNeverRetryable", '!.retryable = c.resolverFailed /\\ c.fault \\in {"503","429","408"} /\\ ~Attempted(c)',
    '!.retryable = c.fault = "lostAck"'],
  ["CompletedPrefixPreserved", '!.stopAfter = c.index-1', '!.stopAfter = c.index-1, !.receipts[c.index] = Empty'],
  ["DryRunAndDeniedZeroWrites", 'IF MethodAllowed("GET", m)', 'IF TRUE', "resolver method guards removed"],
  ["DryRunAndDeniedZeroWrites", 'IF c.dryRun THEN "preview" ELSE "nextItem"', 'IF c.callerDryRun THEN "preview" ELSE "nextItem"', "late dryRun read"],
  ["NoAttemptBeforeSend", '!.pc = "intercept", !.phase = "preflight"',
    '!.pc = "intercept", !.receipts[c.index] = Receipt(c.index,"request-started")', "early request-started"],
  ["ConfirmedEffectReported", '!.outcome = "success",\n                      !.delivered = c.receipts',
    '!.outcome = "success", !.delivered = IF c.mode = "generated" THEN <<Empty,Empty>> ELSE c.receipts', "raw success omits receipts"],
  ...["202", "408", "429"].map(status => ["AmbiguousNeverRetryable", 'c.fault \\in {"400","oversized400"} -> "failed"',
    `c.fault \\in {"400","oversized400","${status}"} -> "failed"`, `HTTP ${status} classified as failed`]),
  ["AmbiguousNeverRetryable", 'c.fault = "ok" -> "completed"', 'c.fault \\in {"ok","roundedId"} -> "completed"',
    "rounded created ID confirmed"],
  ["DefiniteRejectionReported", 'c.fault \\in {"400","oversized400"} -> "failed"', 'c.fault = "400" -> "failed"',
    "oversized HTTP 400 classified as ambiguous"],
  ["DryRunAndDeniedZeroWrites", 'IF c.kind = "httpRejected" THEN "denied" ELSE "invokeTool"', '"invokeTool"',
    "rejected HTTP request admitted"],
  ["NoDispatchAfterDisconnect", '/\\ c.pc = "fetch" /\\ c.connected', '/\\ c.pc = "fetch"', "write dispatched after client disconnect"],
  ["ConnectedResultReachesWire", "!.wire = IF c.connected THEN c.delivered",
    "!.wire = IF c.connected /\\ (\\A k \\in Indices : c.writes[k].dispatchCount = 0) THEN c.delivered", "response replaced after dispatch"],
  ["DryRunAndDeniedZeroWrites", '!.pc = IF owed THEN "refused" ELSE "httpAdmission"', '!.pc = "httpAdmission"', "pipelined request served"],
  ["ConnectedResultReachesWire", '/\\ c.pc = "refused" /\\ calls[3-i].pc = "done"', '/\\ c.pc = "refused"',
    "connection closed under an owed response"],
];
const installerControls = [
  ["UnsupportedPowerShellStops", "v[2] >= 2", "v[2] >= 1", "PowerShell 7.1 admitted"],
  ["ExecutableAlwaysPresentOrRecoverable", 'Private(i,[t EXCEPT !.backup = bytes, !.phase = "cmp"])',
    'IF platform = "sh" THEN active\' = "none" /\\ UNCHANGED cleanupSafe /\\ Update(i,[t EXCEPT !.backup = active, !.phase = "backed_up"]) ELSE Private(i,[t EXCEPT !.backup = bytes, !.phase = "cmp"])', "shell move-aside"],
  ["ExecutableAlwaysPresentOrRecoverable", 'Private(i,[t EXCEPT !.originalHash = active, !.phase = "copyBackup"])',
    'active\' = "none" /\\ UNCHANGED cleanupSafe /\\ Update(i,[t EXCEPT !.backup = active, !.phase = "cleanup"])', "ReplaceFileW error 1177"],
  ["ReportedBackupExists", '!.reported = IF platform = "sh" /\\ t.verifiedBackup THEN i ELSE "none"', "!.reported = i"],
  ["OnlyVerifiedPublished", 'IF t.stage = i THEN "validated" ELSE "cleanup"', '"validated"'],
  ["CleanupNeverDestroysActiveOrLastBackup", 'Update(i,[t EXCEPT !.stage = "none", !.phase = "done"])',
    'Update(i,[t EXCEPT !.stage = "none", !.backup = "none", !.phase = "done"])'],
];

function runControls(fullTrace) {
  for (const [index, controls] of [mutationControls, installerControls].entries()) {
    const name = modules[index];
    const original = readModel(name, "tla");
    const config = readModel(name, "cfg");
    const clean = checkModel(name, config, original);
    requireComplete(clean);
    console.log(name + " control reference: " + clean.summary);
    for (const [invariant, from, to, label] of controls) {
      const isolated = config.replace(/^INVARIANT (\w+)\n/gm, (line, id) => id === invariant ? line : "");
      assert.ok(isolated.includes("INVARIANT " + invariant + "\n"));
      const result = checkModel(name, isolated, replaceOnce(original, from, to));
      requireViolation(result, invariant);
      if (fullTrace) console.log(result.output);
      const steps = [...result.output.matchAll(/^State \d+:/gm)].length - 1;
      console.log("MUTANT " + name + " -> " + invariant + " (" + steps + " transitions, " + result.summary + ")" + (label ? " " + label : ""));
    }
  }
}

function realTests(path, titles, extra = []) {
  const pattern = titles.map(title => title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const output = checked(process.execPath, [...extra, "--test", "--test-reporter=tap", "--test-name-pattern=^(" + pattern + ")$", path]);
  for (const title of titles) {
    assert.ok(output.split("\n").some(line => /^ok \d+ - /.test(line) && line.replace(/^ok \d+ - /, "") === title),
      "Missing or skipped runtime trace: " + title + "\n" + output);
  }
  console.log(path + ": " + titles.length + " coupled traces passed");
}

// The trace files, as the directories hold them, and those among them with todo traces for a finding that is open now.
const formalFiles = (base = root) => ["mcp-server/test", "sdk/test"].flatMap(directory =>
  readdirSync(join(base, directory)).filter(name => /^formal-.*\.test\.mjs$/.test(name)).sort().map(name => directory + "/" + name));
const openFindingFiles = [];

// A trace marked todo asserts a promise that an open finding breaks. It is reported and never counted as passed.
function openFindingTraces(path, extra = [], base = root) {
  const output = checked(process.execPath, [...extra, "--test", "--test-reporter=tap", join(base, path)]);
  const traces = output.split("\n").filter(line => /^(not ok|ok) \d+ - .* # TODO\b/.test(line));
  assert.ok(traces.length > 0, "No open-finding trace ran in " + path + "\n" + output);
  console.log(path + ": " + traces.length + " open-finding traces, " + traces.filter(line => line.startsWith("not ok")).length + " still failing");
}

// A todo trace outside the listed files would run in the package tests and never be reported here, so the
// source of every trace file is held to the list in both directions. There are several ways to mark a trace
// (an option, test.todo, t.todo()), so an unlisted file may not hold the word at all.
export function openFindings(listed, open = openFindingFiles, base = root) {
  const files = listed ?? formalFiles(base);
  assert.deepEqual(open.filter(path => !files.includes(path)), [], "An open-finding file is not a trace file");
  for (const path of files) {
    const marked = /\btodo\b/i.test(readFileSync(join(base, path), "utf8"));
    assert.equal(marked, open.includes(path), marked
      ? path + " holds a todo trace that is not listed as an open finding"
      : path + " is listed as holding open-finding traces and has none");
  }
  if (open.length === 0) console.log("open-finding traces: none in " + files.length + " trace files");
  for (const path of open) openFindingTraces(path, path.startsWith("mcp-server/") ? ["--experimental-loader", sdkLoader()] : [], base);
}

const sdkParent = new URL("../sdk/esm/index.js", import.meta.url).href;
const mcpParent = new URL("../mcp-server/package.json", import.meta.url).href;

function resolveDependency(id, context, next) {
  if (id === "plaky115" || id.startsWith("plaky115/")) return next(id, { ...context, parentURL: sdkParent });
  if (id.startsWith("@modelcontextprotocol/")) return next(id, { ...context, parentURL: mcpParent });
  return next(id, context);
}

function sdkLoader() {
  const source = `const sdkParent = ${JSON.stringify(sdkParent)};
    const mcpParent = ${JSON.stringify(mcpParent)};
    export const resolve = ${resolveDependency};`;
  return "data:text/javascript," + encodeURIComponent(source);
}

async function dispatchTrace() {
  const { requestWithResponse } = await import("../sdk/esm/runtime/http.js");
  const { PlakyError, PlakyUnexpectedStatusError } = await import("../sdk/esm/index.js");
  const { onDispatchPhase } = await import("../sdk/esm/runtime/internal/fetcher.js");
  const trace = [];
  const call = requestWithResponse({ method: "GET", path: "/fixture" }, {
    serverURL: "https://example.test", apiKey: "fixture", maxRetries: 1, idempotencyKey: "explicit",
    interceptors: { request: ({ url, init }) => ({ url, init: { ...init, method: "post" } }) },
    [onDispatchPhase]: (phase, status) => trace.push(status ? phase + " " + status : phase),
    fetch: async (_url, init) => {
      trace.push(init.method);
      return Response.json({}, { status: 429, headers: { "retry-after": "0" } });
    },
  });
  await assert.rejects(call, { constructor: PlakyError, message: "Request interceptor cannot change HTTP method." });
  assert.deepEqual(trace, ["preflight"], "Rewritten request reached dispatch: " + trace.join(" -> "));
  let sends = 0;
  await assert.rejects(requestWithResponse({ method: "POST", path: "/fixture", expectedStatuses: [201] }, {
    serverURL: "https://example.test", apiKey: "fixture", maxRetries: 1,
    fetch: async () => { sends++; return Response.json({}, { status: 202 }); },
  }), error => error instanceof PlakyUnexpectedStatusError && error.status === 202);
  assert.equal(sends, 1);
}

async function dryRunTrace() {
  const { bulkUpdateItems, PlakyClient, PlakyReadOnlyError } = await import("../sdk/esm/index.js");
  const methods = [];
  const client = new PlakyClient({ apiKey: "fixture", interceptors: {
    request: ({ url, init }) => ({ url, init: { ...init, method: "POST" } }),
  }, fetch: async (_url, init) => {
    methods.push(init.method);
    return Response.json({ id: 1 });
  } });
  const options = { space: 1, board: 1, updates: [{ itemId: 100, body: {} }], dryRun: true };
  const pending = bulkUpdateItems(client, options);
  options.dryRun = false;
  await assert.rejects(pending, PlakyReadOnlyError);
  assert.deepEqual(methods, [], "SDK preview dispatched a rewritten resolver request");
}

async function concurrentBatchTrace() {
  const { bulkUpdateItems, PlakyClient, PlakyPartialMutationError } = await import("../sdk/esm/index.js");
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const cancelled = new AbortController();
  const calls = [];
  const client = new PlakyClient({ apiKey: "fixture", maxRetries: 1, fetch: async (url, init) => {
    if (init.method === "GET") return Response.json({ id: new URL(url).pathname.split("/").at(-1) });
    const id = new URL(url).pathname.split("/").at(-2);
    calls.push(id);
    if (id === "100") {
      entered.resolve();
      await gate.promise;
    }
    if (id === "201") throw new TypeError("acknowledgement lost");
    return Response.json({ id });
  } });
  const batch = (ids, options = {}) => bulkUpdateItems(client, { space: 1, board: 2,
    updates: ids.map(itemId => ({ itemId, body: {} })), throwOnError: true, ...options });
  const first = batch(["100","101"], { signal: cancelled.signal, onProgress: () => cancelled.abort() });
  const observed = async promise => {
    try { await promise; }
    catch (error) {
      assert.ok(error instanceof PlakyPartialMutationError);
      return error.receipts.map(r => [r.index, r.targetIds.itemId, r.status, r.attempted, r.mayHaveCommitted]);
    }
    assert.fail("Expected a stopped batch");
  };
  const firstResult = observed(first);
  try {
    await Promise.race([entered.promise, firstResult.then(() => assert.fail("First batch stopped before dispatch"))]);
    assert.deepEqual(await observed(batch(["200","201"])), [
      [0, "200", "completed", true, false], [1, "201", "ambiguous", true, true],
    ]);
  } finally {
    gate.resolve();
    await firstResult;
  }
  assert.deepEqual(await firstResult, [[0, "100", "completed", true, false], [1, "101", "planned", false, false]]);
  assert.deepEqual(calls, ["100","200","201"]);
  console.log("Concurrent batch trace: completed/ambiguous and completed/planned, three dispatches");
}

async function rawSuccessTrace() {
  if (nodeModule.registerHooks) nodeModule.registerHooks({ resolve: resolveDependency });
  else nodeModule.register(sdkLoader());
  const { buildServer } = await import("../mcp-server/esm/server/index.js");
  const { Client, InMemoryTransport } = await import("@modelcontextprotocol/client");
  const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
  const { server } = buildServer({ apiKey: "fixture", serverURL: "https://example.test", mode: "all", scopes: ["read","write"] });
  const client = new Client({ name: "formal-test", version: "0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => server, { transport: b, legacy: "reject" });
  const previous = globalThis.fetch;
  try {
    const methods = [];
    globalThis.fetch = async (_url, init) => {
      methods.push(init.method);
      return Response.json({ message: "space missing" }, { status: 404 });
    };
    await client.connect(a);
    const preview = await client.callTool({ name: "plaky_execute_mutation_workflow", arguments: {
      workflowId: "items.create", dryRun: true, input: { space: "Missing", board: "Board", body: {} },
    } });
    assert.equal(preview.isError, true);
    const { phase, attempted, mayHaveCommitted, receipts } = preview.structuredContent.error;
    assert.deepEqual([phase, attempted, mayHaveCommitted, receipts, methods], ["preflight", false, false, [], ["GET"]]);
    console.log("Dry-run resolver trace: GET failed, preflight, zero receipts");
    globalThis.fetch = async (_url, init) => {
      assert.equal(init.method, "POST");
      return Response.json({ id: "9223372036854775807" }, { status: 201 });
    };
    const result = await client.callTool({ name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} } });
    assert.notEqual(result.isError, true, "Expected a successful raw create with a completed receipt");
    const createdId = "9223372036854775807";
    assert.equal(result.structuredContent.id, createdId);
    assert.deepEqual(result.structuredContent.receipts, [{
      operation: "createItem", index: 0, status: "completed", attempted: true, mayHaveCommitted: false,
      phase: "completed", targetIds: { spaceId: "1", boardId: "2", itemId: createdId },
    }]);
    let sends = 0;
    globalThis.fetch = async () => { sends++; return Response.json({}, { status: 202 }); };
    const unexpected = await client.callTool({ name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} } });
    assert.equal(unexpected.isError, true);
    const detail = unexpected.structuredContent.error;
    assert.deepEqual([detail.name, detail.status, detail.retryable, sends], ["PlakyUnexpectedStatusError", 202, false, 1]);
    assert.equal(detail.receipts.length, 1);
    const [receipt] = detail.receipts;
    assert.deepEqual([receipt.status, receipt.phase, receipt.attempted, receipt.mayHaveCommitted],
      ["ambiguous", "response", true, true]);

    for (const [status, expected] of [[400, "failed"], [408, "ambiguous"], [429, "ambiguous"], [499, "failed"], [500, "ambiguous"]]) {
      let dispatches = 0;
      globalThis.fetch = async () => {
        dispatches++;
        return new Response("error", { status, headers: { "content-length": String(65 * 1024 * 1024) } });
      };
      const result = await client.callTool({ name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} } });
      assert.equal(result.isError, true);
      const error = result.structuredContent.error;
      const ambiguous = expected === "ambiguous";
      assert.deepEqual([dispatches, error.name, error.attempted, error.mayHaveCommitted, error.retryable],
        [1, "PlakyResponseTooLargeError", true, ambiguous, false], "oversized HTTP " + status);
      assert.deepEqual(error.receipts.map(r => [r.status, r.phase, r.attempted, r.mayHaveCommitted]),
        [[expected, "response", true, ambiguous]]);
    }
    console.log("Oversized MCP responses: 400 and 499 failed, 408, 429 and 500 ambiguous, one dispatch each");
  } finally {
    globalThis.fetch = previous;
    await handle.close();
  }
}

function backupPathTrace() {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-formal-install-"));
  try {
    const release = join(dir, "v1.0.0");
    const install = join(dir, "install");
    const target = join(install, "plaky115");
    mkdirSync(release);
    mkdirSync(install);
    writeFileSync(join(dir, "plaky115"), "B");
    const os = process.platform === "darwin" ? "Darwin" : "Linux";
    const arch = process.arch === "arm64" ? "arm64" : "x86_64";
    const archive = "plaky115_" + os + "_" + arch + ".tar.gz";
    const tar = run("tar", ["-czf", join(release, archive), "plaky115"], dir);
    assert.equal(tar.status, 0, tar.output);
    const sum = createHash("sha256").update(readFileSync(join(release, archive))).digest("hex");
    writeFileSync(join(release, "checksums.txt"), sum + "  " + archive + "\n");
    const env = { ...process.env, PLAKY115_VERSION: "v1.0.0", PLAKY115_INSTALL_DIR: install,
      PLAKY115_INSTALL_TESTING: "1", PLAKY115_INSTALL_TEST_BASE_URL: "file://" + dir, PLAKY115_INSTALL_TEST_FAIL_REPLACE: "1" };
    const failReplace = () => {
      const result = run("bash", ["cli/scripts/install.sh"], root, env);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /replacement failed/);
      return result.output;
    };
    assert.doesNotMatch(failReplace(), /backup/i);
    writeFileSync(target, "A", { mode: 0o755 });
    const reported = failReplace().match(/recovery backup preserved at (.+)$/m);
    assert.ok(reported, "Missing verified backup path");
    assert.equal(readFileSync(reported[1], "utf8"), "A");
    assert.equal(readFileSync(target, "utf8"), "A");
    console.log("Shell recovery trace: fresh failure names no backup, replacement failure names verified A");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A zip of stored entries. It is written here because zip tools truncate or refuse a name that contains NUL.
function storedZip(entries) {
  const locals = [], records = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const file = Buffer.from(name, "latin1"), data = Buffer.from(text), local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file.length, 26);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    local.copy(record, 6, 4, 30);
    record.writeUInt32LE(offset, 42);
    locals.push(local, file, data);
    records.push(record, file);
    offset += 30 + file.length + data.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// InstallerReplacement verification under a real PowerShell: an archive whose entry name contains NUL is refused
// by name and installs nothing, and a name that only spells a backslash and a zero is not mistaken for one.
export function powershellArchiveNameTrace(script = join(root, "cli/scripts/install.ps1")) {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-formal-ps-names-"));
  try {
    const archive = "plaky115_Windows_x86_64.zip";
    const attempt = (label, extraName) => {
      const release = join(dir, label, "v1.0.0"), install = join(dir, label, "install");
      mkdirSync(release, { recursive: true });
      mkdirSync(install);
      const bytes = storedZip([["plaky115.exe", "new"], [extraName, "extra"]]);
      writeFileSync(join(release, archive), bytes);
      writeFileSync(join(release, "checksums.txt"), createHash("sha256").update(bytes).digest("hex") + "  " + archive + "\n");
      const result = spawnSync("pwsh", ["-NoProfile", "-Command",
        "try { & $env:INSTALLER_SCRIPT } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }"], {
        encoding: "utf8", timeout: 120_000,
        env: { ...process.env, INSTALLER_SCRIPT: script, PROCESSOR_ARCHITECTURE: "AMD64", PLAKY115_INSTALL_TESTING: "1",
          PLAKY115_VERSION: "v1.0.0", PLAKY115_INSTALL_DIR: install, PLAKY115_INSTALL_TEST_BASE_URL: pathToFileURL(join(dir, label)).href },
      });
      return { status: result.status, stderr: result.stderr.trim(), installed: readdirSync(install), target: join(install, "plaky115.exe") };
    };
    const refused = attempt("nul", "unsafe\0name.txt");
    assert.deepEqual([refused.status, refused.stderr, refused.installed], [1, "archive contains an unsafe path", []]);
    const accepted = attempt("backslash-zero", "notes\\0.9.txt");
    assert.deepEqual([accepted.status, accepted.stderr, accepted.installed], [0, "", ["plaky115.exe"]]);
    assert.equal(readFileSync(accepted.target, "utf8"), "new");
    console.log("PowerShell archive names trace: NUL entry name refused with nothing installed, backslash-zero name installed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The trace stage rebuilds sdk/esm and mcp-server/esm in place and then imports them, so two verifiers in one
// checkout must not run it at the same time. The lock is a directory beside the build inputs, which every
// instance resolves to the same path whatever its TMPDIR. A lock whose owner has exited is taken over.
const traceLock = join(root, "mcp-server", "node_modules", ".plaky115-formal-traces.lock");

function ownerGone(lock) {
  try {
    const pid = Number(readFileSync(join(lock, "pid"), "utf8"));
    try { process.kill(pid, 0); return false; }
    catch (error) { return error.code === "ESRCH"; }
  } catch {
    try { return Date.now() - statSync(lock).mtimeMs > 30_000; }
    catch { return false; }
  }
}

export async function exclusive(lock, fn, pollMs = 250) {
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (ownerGone(lock)) {
        const stale = lock + ".stale-" + process.pid;
        try { renameSync(lock, stale); rmSync(stale, { recursive: true, force: true }); }
        catch { /* another waiter took it over first */ }
      } else {
        await new Promise(resolve => setTimeout(resolve, pollMs));
      }
    }
  }
  try {
    writeFileSync(join(lock, "pid"), String(process.pid));
    return await fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

async function runTraces() {
  for (const pkg of ["sdk", "mcp-server"]) checked("npm", ["--prefix", pkg, "run", "build"]);
  const failures = [];
  async function probe(name, fn) {
    try { await fn(); }
    catch (error) { failures.push(name + ": " + error.message); }
  }
  await probe("GET to POST", dispatchTrace);
  await probe("SingleWriteDispatch", () => realTests("sdk/test/interceptors.test.mjs", [
    "request interceptors cannot rewrite GET to POST before dispatch",
    "request interceptors cannot rewrite PATCH to GET before dispatch",
    "a later GET attempt rewritten to PUT consumes no further retries",
  ]));
  await probe("bulk receipts", () => realTests("sdk/test/workflows.test.mjs", [
    "bulkUpdateItems with dryRun records dry-run per update without calling write",
    "bulkUpdateItems can stop after an ambiguous write failure",
    "bulkUpdateItems forwards cancellation to the in-flight write",
    "bulkUpdateItems preserves completed receipts when progress reporting fails",
    "bulk preview snapshots its mode, selectors, updates and progress handler before resolution",
    "bulk update records a preflight failure when PATCH is rewritten to GET",
    "bulk preview rejects rewritten resolver writes before dispatch",
    "408, 429 and undocumented successes produce ambiguous attempted write receipts",
    "bulk receipts distinguish validation and 4xx from uncertain transport and server failures",
  ]));
  await probe("SDK retry policy", () => realTests("sdk/test/runtime-retry-policy.test.mjs", [
    "only the six documented transient HTTP statuses can retry a GET",
    "Retry-After accepts delay seconds and HTTP dates, bounds waits, and rejects malformed values",
  ]));
  await probe("SDK request overrides", () => realTests("sdk/test/client.test.mjs", [
    "request overrides cannot replace the client transport or credentials",
  ]));
  await probe("MCP preflight", () => realTests("mcp-server/test/server.test.mjs", [
    "mutation serialization and cancellation before fetch retain preflight receipts",
    "invalid mode and scope values fail closed",
  ], ["--experimental-loader", sdkLoader()]));
  await probe("MCP receipts", () => realTests("mcp-server/test/protocol.test.mjs", [
    "a tool filtered out by scope is rejected as unknown over the protocol",
    "every mutation workflow and mutation plan resolves exact targets without writing by default",
    "bulk execution replays canonical plan inputs and preserves receipts on an uncertain write",
    "executing a create plan uses the resolved group and exact body without resolver GETs",
    "invalid subscription IDs fail raw and curated mutation preflight without fetching",
    "resolver failure stays in preflight with zero writes",
    "curated mutation errors are ambiguous, non-retryable, and retain receipts",
    "raw create rejects a fractional ID rounded by JavaScript",
    "oversized HTTP 400 responses retain a definite rejection receipt",
    "raw comment tools publish nonempty string text and reject invalid bodies before fetch",
    "a committed create exceeding the MCP limit returns only its bounded receipt",
    "output validation, compaction and SDK size errors retain the completed mutation receipt",
  ], ["--experimental-loader", sdkLoader()]));
  await probe("MCP abort", () => realTests("mcp-server/test/formal-abort.test.mjs", [
    "an abort at any microtask before dispatch sends no write and leaves an unattempted receipt",
  ], ["--experimental-loader", sdkLoader()]));
  await probe("MCP HTTP", () => realTests("mcp-server/test/formal-http.test.mjs", [
    "HTTP rejections before tool dispatch send no upstream request",
    "HTTP tool gating uses the startup scopes and verified token scopes cannot widen them",
    "HTTP client disconnect during preflight aborts the resolver read and sends no write",
    "HTTP client disconnect after dispatch aborts one write and leaves later batch items unsent",
    "HTTP body limit rejects before dispatch and never replaces a dispatched receipt",
    "HTTP request pipelined behind a dispatched write is refused undispatched and the write keeps its receipt",
    "HTTP write pipelined behind a response that closes the connection is never dispatched",
    "HTTP refusal keeps an admitted caller's connection claimed until its body is discarded and closes any other at once",
    "HTTP write whose caller left while its token verifier was pending is never dispatched, whatever the verifier does then",
    "HTTP disconnect is still observed behind a refused request whose body is unread",
    "HTTP disconnect is observed, and a connected caller answered, behind whatever the caller pipelined",
    "HTTP bytes already written to a caller are still flushed when its side ends inside another message",
    "HTTP malformed bytes behind a dispatched write do not cost the write its receipt",
    "HTTP caller still sending when its write completes reads the receipt, and one that was not admitted is closed at once",
    "HTTP requests that each follow the previous response on one connection are all served",
    "HTTP pipelined CONNECT is observed as a disconnect and no later write is dispatched",
    "HTTP shutdown delivers the receipt of a dispatched write to a caller that is still connected",
    "HTTP shutdown grace expiry is observed as a disconnect and no later write is dispatched",
    "HTTP json, sse and auto responses deliver the same completed, rejected and ambiguous receipts",
    "HTTP skills and documentation resources send no upstream request",
  ], ["--experimental-loader", sdkLoader()]));
  await probe("MCP results", () => realTests("mcp-server/test/formal-results.test.mjs", [
    "includeRaw on a completed write returns the payload inside its bound and only the receipt beyond it",
    "includeRaw on a completed write whose result exceeds the response limit returns its bounded receipt",
    "includeRaw on a completed write that fails output validation or compaction returns the completed receipt",
    "a success body that fails the tool's own response schema is delivered as ambiguous and never retryable",
    "a success body with null in place of an optional array is delivered as completed",
    "an incomplete update-field or override-subscriptions body is refused before any request",
    "a tool body that cannot be sent as written is refused before any request",
    "a rejected write with a hostile error body still delivers the bounded definite rejection receipt",
    "a response body or transport failure that quotes the configured key leaves the receipt classification unchanged",
  ], ["--experimental-loader", sdkLoader()]));
  await probe("MCP body limit option", () => realTests("mcp-server/test/formal-cli.test.mjs", [
    "the --max-body-bytes limit admits a write of exactly that size once and refuses a larger one before dispatch",
  ]));
  await probe("SDK causes", () => realTests("sdk/test/formal-cause.test.mjs", [
    "a failure that quotes the configured key keeps the error class, status and write receipt of one that does not",
  ]));
  await probe("SDK preflight", () => realTests("sdk/test/formal-preflight.test.mjs", [
    "a body the SDK cannot send as written is refused before the interceptor, the dispatch callback and fetch",
    "a write sends the body as it was when the call was made, read once",
    "a batch holding a body that cannot be sent keeps its completed prefix and never attempts that index",
    "a write whose path, query, text body or property name holds an unpaired surrogate is refused before the interceptor, the dispatch callback and fetch",
    "a header or idempotency key HTTP cannot carry is refused before the dispatch callback and fetch, from the caller and from the interceptor",
  ]));
  await probe("SDK redaction", () => realTests("sdk/test/formal-redaction.test.mjs", [
    "SDK batch receipts under a digits-only configured key keep each item ID that contains its digits",
    "an SDK receipt for an item ID equal to a digits-only configured key carries the redaction marker",
  ]));
  await probe("MCP redaction", () => realTests("mcp-server/test/formal-redaction.test.mjs", [
    "a completed create under a digits-only configured key reports an unrelated created ID exactly",
    "a created ID 1368547750 that contains the configured key's digits is reported exactly with includeRaw false",
    "a created ID 1368547750 that contains the configured key's digits is reported exactly with includeRaw true",
    "a created ID 9223372036854775807 that contains the configured key's digits is reported exactly with includeRaw false",
    "a created ID 9223372036854775807 that contains the configured key's digits is reported exactly with includeRaw true",
    "a curated update of an item whose ID contains the configured key's digits is planned and reported exactly",
    "a created ID equal to a digits-only configured key is delivered as the redaction marker on a completed receipt",
  ], ["--experimental-loader", sdkLoader()]));
  await probe("MCP envelope words", () => realTests("mcp-server/test/formal-envelope.test.mjs", [
    "a completed create under a configured key that spells an envelope word is delivered as completed with its ID and receipt",
    "no word the server writes into a write result changes that result when it is the configured key",
    "a configured key equal to an operation ID leaves the operation named in a receipt",
    "a configured key equal to a target ID property name leaves the target IDs of a receipt",
    "a configured key equal to an error class name leaves the error name",
    "a configured key equal to a property name of an API error leaves its bounded violations",
  ], ["--experimental-loader", sdkLoader()]));
  await probe("open findings", () => openFindings());
  await probe("installer replacement", () => realTests("scripts/test-installers.mjs", [
    "both installers fail closed on checksum, archive path, and test-URL boundaries",
    "Unix installer verifies the exact checksum before atomically replacing the binary",
    "Unix installer preserves an existing binary on checksum mismatch",
    "Unix installer preserves the active binary and verified backup on replacement failure",
    "Unix replacement stays executable across interruption on either side of the rename",
  ]));
  await probe("ReportedBackupExists", backupPathTrace);
  const pwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], { encoding: "utf8", timeout: 30_000 });
  if (pwsh.error?.code === "ENOENT") console.log("PowerShell runtime trace skipped: pwsh unavailable");
  else {
    console.log("PowerShell runtime: pwsh " + String(pwsh.stdout).trim() + " on " + process.platform);
    await probe("PowerShell replacement", () => realTests("scripts/test-installers.mjs", [
      "PowerShell replacement preserves a recoverable executable and reports only existing backups",
    ]));
    await probe("PowerShell archive names", () => powershellArchiveNameTrace());
  }
  await probe("CompletedPrefixPreserved", concurrentBatchTrace);
  await probe("SDK preview", dryRunTrace);
  await probe("MCP delivery", rawSuccessTrace);
  if (failures.length) throw new Error(failures.join("\n"));
}

async function main(args) {
  if (args.length === 1 && args[0] === "--help") return console.log(help);
  if (args.length > 1 || (args.length && !["--models", "--mutants", "--traces"].includes(args[0]))) throw new Error(help);
  if (args[0] !== "--traces") verifyToolchain();
  const stages = [["--models", () => runBaselines(args[0] === "--models")], ["--mutants", () => runControls(args[0] === "--mutants")], ["--traces", () => exclusive(traceLock, runTraces)]];
  for (const [flag, check] of stages) {
    if (args.length && args[0] !== flag) continue;
    try { await check(); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
