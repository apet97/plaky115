// A mode and scope selection that mounts no tool is a usage error on the command line and in the programmatic
// constructors. Every mode and scope subset is enumerated, and the accepted ones pin their tool count.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildServer, createPlakyHttpHandler, startPlakyHttpServer } from "../esm/server/index.js";

const bin = fileURLToPath(new URL("../bin/mcp-server.js", import.meta.url));
const modes = ["curated", "generated", "all"];
const scopeNames = ["read", "write", "destructive"];
const subsets = Array.from({ length: 8 }, (_, mask) => scopeNames.filter((_, bit) => mask & (1 << bit)));

// Mounted tool count per mode and scope subset. Zero means the selection is refused.
const mounted = {
  curated: { "": 0, read: 5, write: 0, "read,write": 6, destructive: 0, "read,destructive": 5, "write,destructive": 0, "read,write,destructive": 6 },
  generated: { "": 0, read: 18, write: 11, "read,write": 29, destructive: 0, "read,destructive": 18, "write,destructive": 17, "read,write,destructive": 35 },
  all: { "": 0, read: 23, write: 11, "read,write": 35, destructive: 0, "read,destructive": 23, "write,destructive": 17, "read,write,destructive": 41 },
};

function refusal(mode, scopes) {
  const held = scopes.length === 0 ? "no scopes" : `scope${scopes.length === 1 ? "" : "s"} ${scopes.join(", ")}`;
  return `Mode ${mode} with ${held} mounts no tools; add the ${mode === "curated" ? "read" : "read or write"} scope.`;
}

// No credential is set, so a selection that passes the flag checks stops at the missing API key (exit 1).
function run(args) {
  return spawnSync(process.execPath, [bin, ...args], { env: {}, encoding: "utf8", timeout: 5000 });
}

const missingKey = "PLAKY115_API_KEY (or PLAKY115_API_KEY_AUTH) is required.\n";

test("the command line refuses every mode and scope selection that mounts no tool before it reads a credential", { timeout: 60_000 }, () => {
  const refused = [];
  for (const mode of modes) {
    // The command line cannot express an empty scope set: without --scope it defaults to read.
    for (const scopes of subsets.filter(subset => subset.length > 0)) {
      const result = run(["--mode", mode, ...scopes.flatMap(scope => ["--scope", scope])]);
      const label = `${mode} ${scopes.join(",")}`;
      assert.equal(result.stdout, "", label);
      if (mounted[mode][scopes.join(",")] === 0) {
        refused.push(label);
        assert.equal(result.stderr, `${refusal(mode, scopes)}\nRun with --help for usage.\n`, label);
        assert.equal(result.status, 2, label);
      } else {
        assert.equal(result.stderr, missingKey, label);
        assert.equal(result.status, 1, label);
      }
    }
    const defaulted = run(["--mode", mode]);
    assert.deepEqual([defaulted.status, defaulted.stderr], [1, missingKey], mode);
  }
  assert.deepEqual(refused, ["curated write", "curated destructive", "curated write,destructive", "generated destructive", "all destructive"]);
});

test("a selection that mounts no tool is refused for HTTP before the token is read, and --help still wins", () => {
  const http = run(["--transport", "http", "--port", "0", "--mode", "curated", "--scope", "write"]);
  assert.deepEqual([http.status, http.stdout, http.stderr], [2, "", `${refusal("curated", ["write"])}\nRun with --help for usage.\n`]);
  const repeated = run(["--scope", "destructive", "--scope", "write", "--scope", "destructive"]);
  assert.deepEqual([repeated.status, repeated.stderr], [2, `${refusal("curated", ["destructive", "write"])}\nRun with --help for usage.\n`]);
  for (const args of [["--mode", "curated", "--scope", "write", "--help"], ["--help", "--mode", "generated", "--scope", "destructive"]]) {
    const help = run(args);
    assert.deepEqual([help.status, help.stderr], [0, ""], args.join(" "));
    assert.match(help.stdout, /^plaky115-mcp /);
  }
});

test("the programmatic constructors refuse the same selections with a usage error", async () => {
  const base = { apiKey: "tool-selection-plaky-fixture-key", serverURL: "https://plaky.test" };
  const http = { ...base, authToken: "tool-selection-bearer-fixture-value" };
  for (const mode of modes) {
    for (const scopes of subsets) {
      const label = `${mode} [${scopes.join(",")}]`;
      const count = mounted[mode][scopes.join(",")];
      if (count > 0) {
        assert.equal(buildServer({ ...base, mode, scopes }).tools.length, count, label);
        await createPlakyHttpHandler({ ...http, mode, scopes }).close();
        continue;
      }
      const usage = { name: "UsageError", exitCode: 2, message: refusal(mode, scopes) };
      assert.throws(() => buildServer({ ...base, mode, scopes }), usage, label);
      assert.throws(() => createPlakyHttpHandler({ ...http, mode, scopes }), usage, label);
      await assert.rejects(startPlakyHttpServer({ ...http, mode, scopes, host: "127.0.0.1", port: 0 }), usage, label);
    }
  }
});
