import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { request } from "node:http";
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

const httpToken = "cli-fixture-http-bearer-token";
const defaultBodyBytes = 4 * 1024 * 1024;
const maximumBodyBytes = 35 * 1024 * 1024;

test("--max-body-bytes is documented and refuses anything but a canonical in-range integer for HTTP", () => {
  assert.match(run(["--help"]).stdout, new RegExp(`--max-body-bytes <num> .*1 to ${maximumBodyBytes}.*default ${defaultBodyBytes}`));
  for (const value of ["0", "-1", "+5", "0x10", "1_0", "1e3", "1.5", "05", " 5", "5 ", "", "NaN", String(maximumBodyBytes + 1), "9".repeat(400)]) {
    const result = run(["--transport", "http", "--port", "0", "--max-body-bytes=" + value], httpToken);
    assert.equal(result.status, 2, JSON.stringify(value));
    assert.equal(result.stderr, `--max-body-bytes must be an integer between 1 and ${maximumBodyBytes}.\nRun with --help for usage.\n`);
    assert.equal(result.stdout, "");
  }
  for (const args of [["--max-body-bytes", "1024"], ["--transport", "stdio", "--max-body-bytes", "1024"]]) {
    const result = run(args, httpToken);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stderr, "HTTP options require --transport http.\nRun with --help for usage.\n");
  }
});

async function listen(t, args) {
  const child = spawn(process.execPath, [bin, "--transport", "http", "--port", "0", ...args], {
    env: { PLAKY115_API_KEY: apiKey, PLAKY115_MCP_HTTP_TOKEN: httpToken }, stdio: ["ignore", "ignore", "pipe"],
  });
  t.after(() => child.kill());
  let stderr = "";
  return new Promise((resolve, reject) => {
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
      const started = /^(http:\/\/127\.0\.0\.1:\d+\/mcp) mode=curated scopes=read$/m.exec(stderr);
      if (started) resolve(started[1]);
    });
    child.once("exit", (code) => reject(new Error(`exited ${code}: ${stderr}`)));
  });
}

function docsSearch(url, { declared, bytes }) {
  const revision = "2026-07-28";
  const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "plaky_search_docs", arguments: { query: "upload", limit: 1 },
    _meta: {
      "io.modelcontextprotocol/protocolVersion": revision,
      "io.modelcontextprotocol/clientInfo": { name: "stdio-cli-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  } });
  return new Promise((resolve, reject) => {
    const req = request(url, { method: "POST", agent: false, headers: {
      authorization: "Bearer " + httpToken, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": "plaky_search_docs", "content-length": declared,
    } }, (res) => {
      const parts = [];
      res.on("data", (part) => parts.push(part));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString() }));
      res.on("error", reject);
      if (bytes < declared) res.on("end", () => req.destroy());
    });
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error("no response")));
    req.write(call + " ".repeat(bytes - Buffer.byteLength(call)));
    if (bytes === declared) req.end();
  });
}

for (const [name, args, limit] of [
  ["the default HTTP body limit is unchanged without --max-body-bytes", [], defaultBodyBytes],
  ["--max-body-bytes raises the HTTP body limit to exactly that many bytes", ["--max-body-bytes", String(defaultBodyBytes + 1_048_577)], defaultBodyBytes + 1_048_577],
  ["--max-body-bytes can lower the HTTP body limit", ["--max-body-bytes=2048"], 2048],
]) {
  test(name, { timeout: 30_000 }, async (t) => {
    const url = await listen(t, args);
    const atLimit = await docsSearch(url, { declared: limit, bytes: limit });
    assert.equal(atLimit.status, 200, atLimit.text.slice(0, 200));
    assert.notEqual(JSON.parse(atLimit.text).result.isError, true);
    const over = await docsSearch(url, { declared: limit + 1, bytes: 1024 });
    assert.equal(over.status, 413, over.text.slice(0, 200));
    // A client in another process that uploads the whole over-limit body still reads the 413.
    const seen = [];
    for (let attempt = 0; attempt < 8; attempt++) {
      seen.push(await fetch(url, { method: "POST", body: Buffer.alloc(limit + 1, 0x20),
        headers: { authorization: "Bearer " + httpToken, "content-type": "application/json" },
      }).then((response) => response.status, (error) => error.cause?.code ?? error.message));
    }
    assert.deepEqual(seen, Array(8).fill(413));
  });
}
