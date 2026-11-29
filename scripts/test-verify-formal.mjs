import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { requireViolation } from "./verify-formal.mjs";

const runner = fileURLToPath(new URL("./verify-formal.mjs", import.meta.url));
const jar = process.env.TLA2TOOLS_JAR;
function cli(args, env) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [runner, ...args], {
    encoding: "utf8", timeout: 300_000, maxBuffer: 8 * 1024 * 1024, env: childEnv,
  });
  assert.ifError(result.error);
  return result;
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
