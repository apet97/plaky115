// Coupled trace for the MutationReceipts model: `plaky115-mcp --max-body-bytes` sets the bound that HttpAdmission
// enforces before a tool is dispatched. The option reaches the listener only through the command line, so the trace
// starts the packaged entry point as a child process, with a local fixture in place of Plaky.
// scripts/verify-formal.mjs binds this exact title.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/mcp-server.js", import.meta.url));
const apiKey = "formal-cli-plaky-fixture-key";
const token = "formal-cli-bearer-fixture-value-0001";
const revision = "2026-07-28";
const defaultLimit = 4 * 1024 * 1024;

async function upstreamFixture(t) {
  const requests = [];
  const upstream = createServer((req, res) => {
    req.resume().on("end", () => {
      requests.push(req.method + " " + req.url);
      res.writeHead(201, { "content-type": "application/json" }).end('{"id": 12, "title": "Fixture"}');
    });
  });
  await new Promise((resolve, reject) => upstream.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  return { requests, url: `http://127.0.0.1:${upstream.address().port}` };
}

// The child receives only fixture values: nothing from this process's environment is passed on.
function listen(t, serverURL, args) {
  const child = spawn(process.execPath, [bin, "--transport", "http", "--port", "0", "--mode", "generated",
    "--scope", "read", "--scope", "write", "--server-url", serverURL, ...args], {
    env: { PLAKY115_API_KEY: apiKey, PLAKY115_MCP_HTTP_TOKEN: token }, stdio: ["ignore", "ignore", "pipe"],
  });
  t.after(() => child.kill());
  let stderr = "";
  return new Promise((resolve, reject) => {
    child.stderr.setEncoding("utf8").on("data", chunk => {
      stderr += chunk;
      const started = /^(http:\/\/127\.0\.0\.1:\d+\/mcp) mode=generated scopes=read,write$/m.exec(stderr);
      if (started) resolve(started[1]);
    });
    child.once("error", reject);
    child.once("exit", code => reject(new Error(`exited ${code}: ${stderr}`)));
  });
}

// One plaky_create_item call padded with JSON whitespace. `declared` is its Content-Length and `bytes` what is sent.
function createItem(url, { declared, bytes }) {
  const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} },
    _meta: {
      "io.modelcontextprotocol/protocolVersion": revision,
      "io.modelcontextprotocol/clientInfo": { name: "formal-cli", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  } });
  return new Promise((resolve, reject) => {
    const req = request(url, { method: "POST", agent: false, headers: {
      authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": revision, "mcp-method": "tools/call", "mcp-name": "plaky_create_item", "content-length": declared,
    } }, res => {
      const parts = [];
      res.on("data", part => parts.push(part));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString() }));
      res.on("error", reject);
      // The rest of an over-limit body is never sent: the answer must not depend on it.
      if (bytes < declared) res.on("end", () => req.destroy());
    });
    req.on("error", reject);
    req.setTimeout(20_000, () => req.destroy(new Error("no response")));
    req.write(call + " ".repeat(bytes - Buffer.byteLength(call)));
    if (bytes === declared) req.end();
  });
}

test("the --max-body-bytes limit admits a write of exactly that size once and refuses a larger one before dispatch", { timeout: 120_000 }, async t => {
  for (const [label, args, limit] of [
    ["no option", [], defaultLimit],
    ["a limit below the default", ["--max-body-bytes", "2048"], 2048],
    ["a limit above the default", ["--max-body-bytes=" + (defaultLimit + 1_048_577)], defaultLimit + 1_048_577],
  ]) {
    const { requests, url: serverURL } = await upstreamFixture(t);
    const url = await listen(t, serverURL, args);

    const over = await createItem(url, { declared: limit + 1, bytes: 1024 });
    assert.equal(over.status, 413, label + ": " + over.text.slice(0, 200));
    assert.deepEqual(requests, [], label);

    const atLimit = await createItem(url, { declared: limit, bytes: limit });
    assert.equal(atLimit.status, 200, label + ": " + atLimit.text.slice(0, 200));
    const { result } = JSON.parse(atLimit.text);
    assert.notEqual(result.isError, true, label);
    assert.deepEqual(result.structuredContent.receipts.map(receipt => [receipt.status, receipt.attempted, receipt.mayHaveCommitted, receipt.targetIds]),
      [["completed", true, false, { spaceId: "1", boardId: "2", itemId: "12" }]], label);
    assert.deepEqual(requests, ["POST /v1/public/spaces/1/boards/2/items"], label);
  }
});
