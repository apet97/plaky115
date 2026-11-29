import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const inventory = read("docs/compatibility-inventory.md");

function documented(...names) {
  for (const name of names) assert.ok(inventory.includes(name), `Inventory missing ${name}`);
}

test("SDK imports, response metadata and the search array bridge remain public", () => {
  documented("PlakyClient", "requestWithResponse()", "plaky115/runtime/http.js", "searchItems()", "searchItemsDetailed()", "exportItems()");
  const sdk = read("sdk/src/index.ts");
  assert.match(sdk, /export \{ PlakyClient/);
  assert.match(sdk, /\bsearchItems,/);
  assert.match(read("sdk/src/client/client.ts"), /requestWithResponse<T>\(/);
  assert.ok(JSON.parse(read("sdk/package.json")).exports["./runtime/http.js"]);
});

test("CLI keeps raw commands, explicit body and confirmation flags, and credential compatibility", () => {
  documented("items-export", "--api-key", "--api-key-stdin", "--body", "--confirm");
  const root = read("cli/internal/cli/root.go");
  assert.match(root, /newItemsExportCommand\(getClient\)/);
  assert.match(root, /GetString\("api-key"\)/);
  const operations = JSON.parse(read("openapi/plaky115-operation-metadata.json")).operations;
  const registry = read("cli/internal/cli/raw/raw.go");
  for (const { operationId, method, request } of operations) {
    const name = operationId.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    const command = read(`cli/internal/cli/raw/${name}.go`);
    assert.ok(registry.includes(`new${operationId[0].toUpperCase()}${operationId.slice(1)}Cmd(getClient)`));
    assert.match(command, new RegExp(`Use:\\s*"${name}"`));
    if (request.kind === "json") assert.ok(command.includes('String("body"'));
    if (method === "DELETE") assert.ok(command.includes('Bool("confirm"'));
  }
});

test("MCP inventory describes the registered v2 tools, protocol and read-only docs", () => {
  const deps = JSON.parse(read("mcp-server/package.json")).dependencies;
  assert.equal(deps["@modelcontextprotocol/server"], "2.4.0");
  assert.match(deps.zod, /^\^?4\./);
  documented("@modelcontextprotocol/server@2.4.0", "2026-07-28", "Zod 4", "35 raw tools", "41 tools",
    "plaky_execute_workflow", "plaky_workspace_context.value", "structuredContent.data", "plaky://docs/*");
  assert.match(read("mcp-server/src/server/stdio.ts"), /2026-07-28/);
  const curated = read("mcp-server/src/tools/curated/index.ts");
  const modules = [...curated.matchAll(/import \{ (\w+Tool) \} from "\.\/(.+?)\.js";/g)];
  assert.equal(modules.length, 6);
  for (const [, symbol, module] of modules) {
    assert.ok(curated.split("export const curatedTools:")[1].includes(symbol));
    const tool = read(`mcp-server/src/tools/curated/${module}.ts`).match(/name: "(plaky_\w+)"/)[1];
    assert.notEqual(tool, "plaky_execute_workflow");
    documented(tool);
  }
  assert.match(read("mcp-server/src/tools/curated/search-docs.ts"), /registerResource\("docs-index", "plaky:\/\/docs\/index"/);
  const operations = JSON.parse(read("openapi/plaky115-operation-metadata.json")).operations;
  assert.equal(operations.length, 35);
  assert.equal(operations.filter(op => op.method === "GET").length, 18);
});
