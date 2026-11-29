import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/mcp-server.js", import.meta.url));
const apiKey = "cli-fixture-plaky-key";
function run(args, token = "") {
  return spawnSync(process.execPath, [bin, ...args], {
    env: { PLAKY115_API_KEY: apiKey, PLAKY115_MCP_HTTP_TOKEN: token },
    encoding: "utf8", timeout: 5000,
  });
}

test("help documents stdio, HTTP authentication, routing and skills", () => {
  const result = run(["--help"]);
  assert.equal(result.status, 0);
  for (const term of ["--transport stdio|http", "--host", "--port", "--path", "--allowed-host", "--allowed-origin",
    "--allow-remote-bind", "PLAKY115_MCP_HTTP_TOKEN", "plaky115", "skills"]) assert.ok(result.stdout.includes(term), term);
  assert.equal(result.stderr, "");
});

test("default and explicit stdio reject HTTP flags, unknown transports and argv tokens", () => {
  for (const args of [["--transport", "sse"], ["--transport", "stdio", "--host", "localhost"], ["--port", "0"],
    ["--path", "/rpc"], ["--allowed-host", "localhost"], ["--allowed-origin", "localhost"], ["--allow-remote-bind"],
    ["--transport", "http", "--auth-token", "fixture"]]) {
    assert.equal(run(args).status, 2, args.join(" "));
  }
  for (const value of ["65536", "3.1", "-1", "NaN", ""]) assert.equal(run(["--transport", "http", "--port=" + value]).status, 2);
});

test("HTTP CLI fails closed without a separate strong environment token", () => {
  for (const token of ["", "short", " leading-whitespace-token", apiKey]) {
    const result = run(["--transport", "http", "--port", "0"], token);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /token/i);
    for (const secret of [token, apiKey].filter(Boolean)) assert.ok(!result.stderr.includes(secret));
  }
});
