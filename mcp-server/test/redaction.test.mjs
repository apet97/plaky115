import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { buildServer } from "../esm/server/index.js";

const MARKER = "[REDACTED_PLAKY_API_KEY]";
const apiKey = ["opaque", "mcp", "credential", "0123456789abcdef"].join("-");

let upstream;
let serverURL;
let mode = "json";

before(async () => {
  upstream = createServer((req, res) => {
    const key = String(req.headers["x-api-key"]);
    if (mode === "json") {
      res.writeHead(404, { "content-type": "application/json", "x-request-id": `req-${key}` });
      res.end(JSON.stringify({ errorCode: key, errorLabel: "SPACE_NOT_FOUND", message: `No space for key ${key}.`, status: 404 }));
    } else if (mode === "text") {
      res.writeHead(403, { "content-type": "text/plain", "x-request-id": key });
      res.end(`upstream proxy rejected credential ${key}`);
    } else if (mode === "not-json") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${key} is not JSON`);
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 1, title: `Space ${key}`, description: key }));
    }
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  serverURL = `http://127.0.0.1:${upstream.address().port}`;
});

after(async () => {
  await new Promise((resolve) => upstream.close(resolve));
});

async function callGetSpace(reflection) {
  mode = reflection;
  const { server } = buildServer({ apiKey, serverURL, mode: "generated", scopes: ["read"] });
  const client = new Client({ name: "plaky115-redaction-test", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => server, { transport: serverTransport, legacy: "reject" });
  await client.connect(clientTransport);
  try {
    return await client.callTool({ name: "plaky_get_space", arguments: { spaceId: 1 } });
  } finally {
    await client.close();
    await handle.close();
  }
}

test("a raw tool error never returns the configured key the upstream reflected", async () => {
  for (const reflection of ["json", "text", "not-json"]) {
    const result = await callGetSpace(reflection);
    assert.equal(result.isError, true, reflection);
    const returned = JSON.stringify(result);
    assert.ok(!returned.includes(apiKey), `${reflection}: ${returned.replaceAll(apiKey, "<KEY>")}`);
    assert.ok(!returned.includes(apiKey.slice(0, 10)), `${reflection}: ${returned}`);
    if (reflection === "json") {
      assert.equal(result.structuredContent.error.message, `No space for key ${MARKER}.`);
      assert.equal(result.structuredContent.error.requestId, `req-${MARKER}`);
      assert.equal(result.structuredContent.error.code, MARKER);
    }
    if (reflection === "text") {
      assert.equal(result.structuredContent.error.message, `upstream proxy rejected credential ${MARKER}`);
      assert.equal(result.structuredContent.error.requestId, MARKER);
    }
  }
});

test("a raw tool result never returns the configured key the upstream reflected", async () => {
  const result = await callGetSpace("data");
  assert.notEqual(result.isError, true);
  const returned = JSON.stringify(result);
  assert.ok(!returned.includes(apiKey), returned.replaceAll(apiKey, "<KEY>"));
  assert.equal(result.structuredContent.title, `Space ${MARKER}`);
});
