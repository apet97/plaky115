import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { buildServer, createPlakyHttpHandler, startPlakyHttpServer } from "../esm/server/index.js";

const bin = fileURLToPath(new URL("../bin/mcp-server.js", import.meta.url));
const modes = ["curated", "generated", "all"];
const scopeNames = ["read", "write", "destructive"];
const subsets = Array.from({ length: 8 }, (_, mask) => scopeNames.filter((_, bit) => mask & (1 << bit)));

const mounted = {
  curated: { "": 0, read: 5, write: 0, "read,write": 6, destructive: 0, "read,destructive": 5, "write,destructive": 0, "read,write,destructive": 6 },
  generated: { "": 0, read: 18, write: 11, "read,write": 29, destructive: 0, "read,destructive": 18, "write,destructive": 17, "read,write,destructive": 35 },
  all: { "": 0, read: 23, write: 11, "read,write": 35, destructive: 0, "read,destructive": 23, "write,destructive": 17, "read,write,destructive": 41 },
};

function refusal(mode, scopes) {
  const held = scopes.length === 0 ? "no scopes" : `scope${scopes.length === 1 ? "" : "s"} ${scopes.join(", ")}`;
  return `Mode ${mode} with ${held} mounts no tools; add the ${mode === "curated" ? "read" : "read or write"} scope.`;
}

function run(args) {
  return spawnSync(process.execPath, [bin, ...args], { env: {}, encoding: "utf8", timeout: 5000 });
}

const missingKey = "PLAKY115_API_KEY (or PLAKY115_API_KEY_AUTH) is required.\n";

test("the command line refuses every mode and scope selection that mounts no tool before it reads a credential", { timeout: 60_000 }, () => {
  const refused = [];
  for (const mode of modes) {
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

test("the tool list of each mode stays within its context budget", async t => {
  for (const [mode, scopes, kibibytes] of [
    ["curated", ["read"], 32], ["curated", scopeNames, 48], ["generated", ["read"], 28], ["generated", scopeNames, 60], ["all", scopeNames, 104],
  ]) {
    const label = `${mode} ${scopes.join(",")}`;
    const client = new Client({ name: "budget-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    const server = serveStdio(() => buildServer({ mode, scopes, apiKey: "fixture" }).server, { legacy: "reject", transport: remote });
    t.after(async () => { await client.close(); await server.close(); });
    await client.connect(local);
    const { tools } = await client.listTools();
    assert.equal(tools.length, mounted[mode][scopes.join(",")], label);
    const bytes = Buffer.byteLength(JSON.stringify(tools));
    assert.ok(bytes <= kibibytes * 1024, `${label}: ${bytes} bytes`);
    for (const { name, description } of tools) assert.ok(description.length <= 1024, `${name}: ${description.length} characters`);
    const instructions = client.getInstructions();
    assert.ok(instructions.length <= 2048, `${instructions.length} characters`);
    assert.match(instructions, /^Find, read, plan and write Plaky spaces, boards, items, fields, groups, comments, files, subscribers, users and teams\./);
    const unresolved = [];
    const visit = (schema, root) => {
      if (schema === null || typeof schema !== "object") return;
      if (typeof schema.$ref === "string") {
        const target = schema.$ref.slice(2).split("/").reduce((node, part) => node?.[part], root);
        if (!schema.$ref.startsWith("#/") || target === undefined) unresolved.push(schema.$ref);
      }
      for (const child of Object.values(schema)) visit(child, root);
    };
    for (const { inputSchema, outputSchema } of tools) for (const schema of [inputSchema, outputSchema]) visit(schema, schema);
    assert.deepEqual(unresolved, [], label);
  }
});
