import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkModel, exclusive, requireViolation } from "./verify-formal.mjs";

const runner = fileURLToPath(new URL("./verify-formal.mjs", import.meta.url));
const jar = process.env.TLA2TOOLS_JAR;
function childEnvironment(env) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  return childEnv;
}
function cli(args, env) {
  const result = spawnSync(process.execPath, [runner, ...args], {
    encoding: "utf8", timeout: 300_000, maxBuffer: 8 * 1024 * 1024, env: childEnvironment(env),
  });
  assert.ifError(result.error);
  return result;
}
function start(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: childEnvironment(env), stdio: ["ignore", "pipe", "pipe"] });
    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", text => { output[name] += text; });
    child.on("error", reject);
    child.on("close", status => resolve({ status, ...output }));
  });
}
// The JVM default is replaced by a path that cannot be written, which stands for a host temp directory that
// another TLC process is deleting from. Only a run that names its own java.io.tmpdir can parse Naturals.
function unusableJavaTmp(dir) {
  return { JAVA_TOOL_OPTIONS: "-Djava.io.tmpdir=" + join(dir, "shared-java-tmp") };
}

test("help works without a jar and unknown options fail", () => {
  const env = { TLA2TOOLS_JAR: join(tmpdir(), "nonexistent-plaky115-tool.jar") };
  assert.match(cli(["--help"], env).stdout, /Usage:.*--mutants/);
  assert.equal(cli(["--help"], env).status, 0);
  assert.notEqual(cli(["--model"], env).status, 0);
});

test("jar integrity failure precedes Java or model execution", t => {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-formal-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "tool.jar");
  writeFileSync(path, "broken fixture");
  const result = cli(["--models"], { TLA2TOOLS_JAR: path, PATH: dir });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SHA-256 mismatch/);
});

test("a mutant must exhibit the named invariant and an actual trace", () => {
  const output = "Error: Invariant SingleWriteDispatch is violated.\nState 2:\n";
  requireViolation({ status: 12, output }, "SingleWriteDispatch");
  for (const result of [
    { status: 0, output }, { status: 1, output }, { status: 12, output: output.replace("SingleWriteDispatch", "Other") },
    { status: 12, output: output.split("\n")[0] }, { status: 11, output: "Error: Deadlock reached." },
  ]) assert.throws(() => requireViolation(result, "SingleWriteDispatch"));
});

test("TLC unpacks standard modules inside its own run directory", t => {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-formal-test-"));
  const previous = process.env.JAVA_TOOL_OPTIONS;
  t.after(() => {
    if (previous === undefined) delete process.env.JAVA_TOOL_OPTIONS;
    else process.env.JAVA_TOOL_OPTIONS = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.JAVA_TOOL_OPTIONS = unusableJavaTmp(dir).JAVA_TOOL_OPTIONS;
  const result = checkModel("Tiny", "INIT Init\nNEXT Next\n",
    "---- MODULE Tiny ----\nEXTENDS Naturals\nVARIABLE x\nInit == x = 0\nNext == x' = (x + 1) % 3\n====\n");
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^Parsing file .*plaky115-tlc-[^\\/]+[\\/]java-tmp[\\/]Naturals\.tla$/m);
  assert.match(result.summary, /^7 generated, 3 distinct, /);
  assert.equal(existsSync(join(dir, "shared-java-tmp")), false);
});

test("concurrent verifiers exhaust both graphs without a shared Java temp directory", async t => {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-formal-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { TMPDIR: dir, ...unusableJavaTmp(dir), ...(jar ? { TLA2TOOLS_JAR: jar } : {}) };
  const runs = await Promise.all([1, 2, 3].map(() => start([runner, "--models"], env)));
  const graphs = runs.map(run => {
    assert.equal(run.status, 0, run.stderr + run.stdout);
    return run.stdout.split("\n").filter(line => line.includes(" exhaustive, deadlock-free: "))
      .map(line => line.replace(/, \d+ ms /, " "));
  });
  assert.equal(graphs[0].length, 2);
  assert.deepEqual(graphs[1], graphs[0]);
  assert.deepEqual(graphs[2], graphs[0]);
  assert.deepEqual(readdirSync(dir), []);
});

test("the trace stage lock admits one holder at a time and is taken over from a dead owner", async t => {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-formal-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, "lock");
  const log = join(dir, "log");
  const dead = spawnSync(process.execPath, ["-e", ""]);
  mkdirSync(lock);
  writeFileSync(join(lock, "pid"), String(dead.pid));
  await exclusive(lock, () => writeFileSync(log, ""), 10);
  assert.equal(existsSync(lock), false);

  const holder = `import { appendFileSync } from "node:fs";
    import { exclusive } from ${JSON.stringify(new URL("./verify-formal.mjs", import.meta.url).href)};
    await exclusive(${JSON.stringify(lock)}, async () => {
      appendFileSync(${JSON.stringify(log)}, "enter\\n");
      await new Promise(resolve => setTimeout(resolve, 150));
      appendFileSync(${JSON.stringify(log)}, "exit\\n");
    }, 10);`;
  const holders = await Promise.all([1, 2, 3, 4].map(() => start(["--input-type=module", "-e", holder], {})));
  for (const run of holders) assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(log, "utf8"), "enter\nexit\n".repeat(4));
  assert.equal(existsSync(lock), false);
  await assert.rejects(exclusive(lock, () => { throw new Error("stage failed"); }), /stage failed/);
  assert.equal(existsSync(lock), false);
});

test("the full verifier exits cleanly with both complete graphs and every named control killed", t => {
  const dir = mkdtempSync(join(tmpdir(), "plaky115-formal-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = cli([], { TMPDIR: dir, ...(jar ? { TLA2TOOLS_JAR: jar } : {}) });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /BASELINE VIOLATION/);
  const invariants = {
    MutationReceipts: ["SingleWriteDispatch", "DryRunAndDeniedZeroWrites", "NoAttemptBeforeSend",
      "ConfirmedEffectReported", "AmbiguousNeverRetryable", "DefiniteRejectionReported", "CompletedPrefixPreserved",
      "NoDispatchAfterDisconnect", "ConnectedResultReachesWire"],
    InstallerReplacement: ["OnlyVerifiedPublished", "ExecutableAlwaysPresentOrRecoverable",
      "CleanupNeverDestroysActiveOrLastBackup", "ReportedBackupExists", "UnsupportedPowerShellStops"],
  };
  for (const [model, names] of Object.entries(invariants)) {
    const baseline = result.stdout.split("\n").find(line => line.startsWith(model + " exhaustive, deadlock-free: "));
    assert.ok(baseline?.endsWith("[" + names.join(", ") + "]"), baseline);
    const counts = baseline.match(/\d+ generated, \d+ distinct/)[0];
    assert.ok(result.stdout.includes(model + " control reference: " + counts + ","));
  }
  assert.deepEqual([...result.stdout.matchAll(/^MUTANT \w+ -> (\w+) /gm)].map(hit => hit[1]).sort(), [
    ...Object.values(invariants).flat(), ...Array(3).fill("DryRunAndDeniedZeroWrites"),
    "NoAttemptBeforeSend", "ConfirmedEffectReported", ...Array(4).fill("AmbiguousNeverRetryable"),
    "SingleWriteDispatch", "SingleWriteDispatch", "ConfirmedEffectReported",
    "ExecutableAlwaysPresentOrRecoverable",
  ].sort());
  for (const label of ["rejected HTTP request admitted", "write dispatched after client disconnect", "response replaced after dispatch"]) {
    assert.ok(result.stdout.split("\n").some(line => line.startsWith("MUTANT MutationReceipts -> ") && line.endsWith(") " + label)), label);
  }
  assert.ok(result.stdout.includes("mcp-server/test/formal-abort.test.mjs: 1 coupled traces passed\n"));
  assert.ok(result.stdout.includes("mcp-server/test/formal-http.test.mjs: 7 coupled traces passed\n"));
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith("plaky115-tlc-")), []);
});
