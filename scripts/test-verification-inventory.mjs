import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verificationPlan, verificationScriptNames } from "./lib/verification-plan.mjs";
import { VerificationCommandError } from "./lib/verification-runner.mjs";
import { runGate } from "./verify-offline.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(`${root}/package.json`, "utf8"));

test("verify accounts for every tracked scripts/test-*.mjs file", () => {
  const tracked = execFileSync("git", ["ls-files", "scripts/test-*.mjs"], {
    cwd: root,
    encoding: "utf8",
  }).trim().split("\n").filter(Boolean).sort();
  const reachable = collectReachableScripts(pkg.scripts, "verify");
  const commands = [
    ...[...reachable].map((name) => pkg.scripts[name]),
    ...verificationScriptNames().map((name) => pkg.scripts[name]),
  ].join("\n");
  const missing = tracked.filter((path) => !commands.includes(path));

  assert.deepEqual(missing, [], `tracked verification tests missing from npm run verify: ${missing.join(", ")}`);
});

test("verification plan is explicit and every referenced npm script exists", () => {
  const missing = verificationScriptNames().filter((name) => typeof pkg.scripts[name] !== "string");
  assert.deepEqual(missing, [], `verification plan references missing package scripts: ${missing.join(", ")}`);
});

test("only the formal gate, which runs the model checker, has a time limit of its own, and a gate is stopped at its limit", async () => {
  const own = verificationPlan.filter((gate) => gate.timeoutMs !== undefined).map((gate) => [gate.id, gate.timeoutMs]);
  assert.deepEqual(own, [["formal-tests", 1_200_000]]);
  const gate = { id: "held", kind: "command", phase: "check", command: process.execPath, args: ["-e", "setTimeout(() => undefined, 30_000)"], timeoutMs: 300 };
  const report = { gates: [] };
  const started = performance.now();
  await assert.rejects(runGate(gate, { report, worktreeRoot: root, cliBinary: "" }), VerificationCommandError);
  assert.deepEqual(report.gates.map(({ id, status }) => [id, status]), [["held", "failed"]]);
  assert.ok(performance.now() - started < 20_000);
});

function collectReachableScripts(scripts, entrypoint) {
  const visited = new Set();
  const pending = [entrypoint];
  while (pending.length > 0) {
    const name = pending.pop();
    if (visited.has(name)) continue;
    assert.equal(typeof scripts[name], "string", `missing package script ${name}`);
    visited.add(name);
    for (const match of scripts[name].matchAll(/\bnpm run ([\w:-]+)/g)) {
      pending.push(match[1]);
    }
  }
  return visited;
}
