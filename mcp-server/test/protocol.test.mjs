import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import metadata from "../../openapi/plaky115-operation-metadata.json" with { type: "json" };
import { MUTATION_WORKFLOW_IDS, READ_WORKFLOW_IDS } from "../esm/tools/curated/workflow-schemas.js";
import { PlakyClient, PlakyOutputLimitError } from "plaky115";
import { selectTools } from "../esm/server/modes.js";
import { buildServer } from "../esm/server/index.js";

async function connectedPair(options = {}) {
  const { server } = buildServer({
    apiKey: "test-api-key",
    mode: "all",
    scopes: ["read", "write", "destructive"],
    ...options,
  });
  const client = new Client({ name: "plaky115-test-client", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => server, { transport: serverTransport, legacy: "reject" });
  await client.connect(clientTransport);
  return { client, server: handle };
}

test("public listTools exposes registered tools and output schemas", async () => {
  const { client, server } = await connectedPair();
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 41);
    assert.ok(tools.some((tool) => tool.name === "plaky_search_docs"));
    assert.ok(tools.some((tool) => tool.name === "plaky_upload_item_file"));
    for (const tool of tools) assert.ok(tool.outputSchema, `${tool.name} missing outputSchema`);
  } finally {
    await server.close();
  }
});

test("public callTool invokes a known curated tool", async () => {
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read"] });
  try {
    const response = await client.callTool({ name: "plaky_search_docs", arguments: { query: "spaces", limit: 1 } });
    assert.notEqual(response.isError, true);
    assert.ok(Array.isArray(response.structuredContent.hits));
  } finally {
    await server.close();
  }
});

test("a tool filtered out by scope is rejected as unknown over the protocol", async () => {
  const { client, server } = await connectedPair({ scopes: ["read"] });
  try {
    await assert.rejects(client.callTool({ name: "plaky_delete_item", arguments: { spaceId: 1, boardId: 2, itemId: 3 } }), /not found/i);
  } finally {
    await server.close();
  }
});

test("known Plaky API errors stay structured through public callTool", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: "space not found" }), {
      status: 404,
      headers: { "content-type": "application/json", "x-request-id": "req_public" },
    });
  const { client, server } = await connectedPair({ mode: "generated", scopes: ["read"], serverURL: "https://example.test" });
  try {
    const response = await client.callTool({ name: "plaky_list_spaces", arguments: { page: 1 } });
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent.error.category, "api");
    assert.equal(response.structuredContent.error.name, "PlakyNotFoundError");
    assert.equal(response.structuredContent.error.status, 404);
    assert.equal(response.structuredContent.error.requestId, "req_public");
    assert.equal(response.structuredContent.error.retryable, false);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("unknown tool calls use the public SDK's not-found protocol error", async () => {
  const { client, server } = await connectedPair();
  try {
    await assert.rejects(client.callTool({ name: "plaky_missing_tool", arguments: {} }), /not found/i);
  } finally {
    await server.close();
  }
});

test("invalid known-tool arguments use native MCP input validation", async () => {
  const { client, server } = await connectedPair();
  try {
    const response = await client.callTool({ name: "plaky_search_docs", arguments: {} });
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /Invalid arguments.*query/i);
  } finally {
    await server.close();
  }
});

test("missing required body surfaces as an in-band tool error over the protocol", async () => {
  const { client, server } = await connectedPair();
  try {
    const response = await client.callTool({ name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2 } });
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /body/i);
  } finally {
    await server.close();
  }
});

test("raw int64 identifiers preserve decimal strings and reject unsafe numbers before fetch", async () => {
  const previousFetch = globalThis.fetch;
  let calls = 0;
  let path = "";
  globalThis.fetch = async (url) => {
    calls++;
    path = new URL(url).pathname;
    return new Response("{}", { headers: { "content-type": "application/json" } });
  };
  const { client, server } = await connectedPair({ mode: "generated", scopes: ["read"], serverURL: "https://example.test" });
  try {
    const exact = await client.callTool({ name: "plaky_get_space", arguments: { spaceId: "9007199254740992" } });
    assert.notEqual(exact.isError, true);
    assert.match(path, /\/9007199254740992$/);

    const unsafe = await client.callTool({ name: "plaky_get_space", arguments: { spaceId: 9007199254740992 } });
    assert.equal(unsafe.isError, true);
    assert.equal(calls, 1);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("raw required JSON bodies reject non-object roots before fetch", async () => {
  const previousFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("{}"); };
  const { client, server } = await connectedPair({ mode: "generated", scopes: ["write"], serverURL: "https://example.test" });
  try {
    for (const body of [null, [], "value", 1, true]) {
      const response = await client.callTool({ name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body } });
      assert.equal(response.isError, true);
    }
    assert.equal(calls, 0);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("upload validation failures return the standard validation envelope", async () => {
  const { client, server } = await connectedPair({ mode: "generated", scopes: ["write"] });
  try {
    const response = await client.callTool({
      name: "plaky_upload_item_file",
      arguments: { spaceId: 1, boardId: 2, itemId: 3, fileBase64: "not canonical!", fileName: "x.txt" },
    });
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent.error.category, "validation");
    assert.equal(response.structuredContent.error.name, "UploadValidationError");
    assert.equal(response.structuredContent.error.retryable, false);
    assert.match(response.structuredContent.error.message, /canonical base64/i);
  } finally {
    await server.close();
  }
});

test("connection and decode failures use safe retry-aware envelopes", async () => {
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      throw new TypeError("connection refused");
    };
    let pair = await connectedPair({ mode: "generated", scopes: ["read"], serverURL: "https://example.test" });
    try {
      const response = await pair.client.callTool({ name: "plaky_list_spaces", arguments: {} });
      assert.equal(response.structuredContent.error.category, "connection");
      assert.equal(response.structuredContent.error.retryable, true);
    } finally {
      await pair.server.close();
    }

    globalThis.fetch = async () => new Response("not-json", { status: 200, headers: { "content-type": "application/json", "x-request-id": "req_decode" } });
    pair = await connectedPair({ mode: "generated", scopes: ["read"], serverURL: "https://example.test" });
    try {
      const response = await pair.client.callTool({ name: "plaky_list_spaces", arguments: {} });
      assert.equal(response.structuredContent.error.category, "decode");
      assert.equal(response.structuredContent.error.requestId, "req_decode");
      assert.equal(response.structuredContent.error.retryable, false);
    } finally {
      await pair.server.close();
    }
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("sensitive download URLs remain available only in the direct tool response", async () => {
  const previousFetch = globalThis.fetch;
  const signedURL = "https://download.example.test/file?signature=direct-response-only";
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ url: signedURL, expiresInSeconds: 60 }), {
      headers: { "content-type": "application/json" },
    });
  const { client, server } = await connectedPair({ mode: "generated", scopes: ["read"], serverURL: "https://example.test" });
  try {
    const response = await client.callTool({
      name: "plaky_get_item_file_download",
      arguments: { spaceId: 1, boardId: 2, itemId: 3, itemFileId: 4 },
    });
    assert.ok(!JSON.stringify(response.content).includes(signedURL));
    assert.equal(response.structuredContent.url, signedURL);
    assert.equal(response.structuredContent.expiresInSeconds, 60);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("listed tool input parameters include useful descriptions", async () => {
  const { client, server } = await connectedPair();
  try {
    const { tools } = await client.listTools();
    const missing = [];
    const validator = new AjvJsonSchemaValidator();
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, "object", tool.name);
      assert.ok(tool.description.length > 3, tool.name);
      const validate = validator.getValidator(tool.inputSchema);
      assert.equal(validate([]).valid, false, tool.name);
      const properties = tool.inputSchema.properties;
      assert.ok(properties, tool.name);
      if (tool.name === "plaky_get_current_user") assert.equal(tool.inputSchema.additionalProperties, false);
      assert.equal(Object.keys(properties).length > 0, tool.name !== "plaky_get_current_user", tool.name);
      const op = metadata.operations.find(op => op.mcpName === tool.name);
      if (op) {
        const params = [...(op.parameters ?? []), ...(op.pagination?.inputs ?? [])];
        const required = params.filter(p => p.required).map(p => p.name);
        if (op.request.kind === "json") required.push("body");
        if (op.request.kind === "multipart") required.push("fileBase64", "fileName");
        assert.deepEqual((tool.inputSchema.required ?? []).toSorted(), [...new Set(required)].sort(), tool.name);
        const expected = params.map(p => p.name);
        if (op.request.kind === "json") expected.push("body");
        if (op.request.kind === "multipart") expected.push("fileBase64", "fileName", "contentType");
        if (op.success.kind !== "void" && !op.sensitiveOutput && op.compactKind !== "raw") expected.push("includeRaw");
        assert.deepEqual(Object.keys(properties).sort(), [...new Set(expected)].sort(), tool.name);
      }
      if (properties.workflowId) {
        const ids = tool.name === "plaky_execute_read_workflow" ? READ_WORKFLOW_IDS : MUTATION_WORKFLOW_IDS;
        assert.deepEqual(properties.workflowId.enum, ids);
        assert.deepEqual(properties.input.anyOf.map(schema => schema.title), ids);
        assert.ok(properties.input.anyOf.some(schema => schema.properties.spaceId));
        const workflowId = ids.includes("items.search") ? "items.search" : "items.create";
        const fields = workflowId === "items.search" ? { query: "test" } : { body: {} };
        assert.equal(validate({ workflowId, input: { ...fields, spaceId: 1, boardId: 2 } }).valid, true, tool.name);
        assert.equal(validate({ workflowId, input: { ...fields, spaceId: 1 } }).valid, false, tool.name);
        assert.equal(validate({ workflowId, input: {} }).valid, false, tool.name);
        assert.deepEqual(tool.inputSchema.allOf.map(rule => rule.if.properties.workflowId.const), ids);
      }
      for (const [param, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        const description = typeof schema.description === "string" ? schema.description.trim() : "";
        if (description.length < 3 || description.toLowerCase() === param.toLowerCase()) {
          missing.push(`${tool.name}.${param}`);
        }
      }
    }
    assert.deepEqual(missing, []);
  } finally {
    await server.close();
  }
});

test("read workflows are available under read scope while mutation execution is absent", async () => {
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read"] });
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.some((tool) => tool.name === "plaky_execute_read_workflow"));
    assert.ok(tools.some((tool) => tool.name === "plaky_plan_mutation"));
    assert.ok(!tools.some((tool) => tool.name === "plaky_execute_mutation_workflow"));
  } finally {
    await server.close();
  }
});

test("every read workflow accepts its exact valid input", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = new URL(url.toString()).pathname;
    if (path.endsWith("/spaces/1")) return Response.json({ id: 1, title: "Space" });
    if (path.endsWith("/spaces/1/boards/2")) return Response.json({ id: 2, title: "Board" });
    if (path.endsWith("/spaces/1/boards/2/items/3")) return Response.json({ id: 3, title: "Item" });
    if (path.endsWith("/comments")) return new Response("[]", { headers: { "content-type": "application/json" } });
    if (path.endsWith("/items")) return new Response(JSON.stringify({ data: [{ id: 3, title: "Item" }], hasMore: false }), { headers: { "content-type": "application/json" } });
    if (path.endsWith("/boards")) return new Response(JSON.stringify({ data: [{ id: 2, title: "Board" }], hasMore: false }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ data: [{ id: 1, title: "Space" }], hasMore: false }), { headers: { "content-type": "application/json" } });
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read"], serverURL: "https://example.test" });
  try {
    const inputs = [
      { workflowId: "workspace.map", input: {} },
      { workflowId: "items.search", input: { spaceId: 1, boardId: 2, query: "needle", limit: 5 } },
      { workflowId: "comments.thread", input: { spaceId: 1, boardId: 2, itemId: 3, limit: 5 } },
      { workflowId: "export.items", input: { spaceId: 1, boardId: 2, format: "jsonl" } },
    ];
    for (const args of inputs) {
      const response = await client.callTool({ name: "plaky_execute_read_workflow", arguments: args });
      assert.notEqual(response.isError, true, `${args.workflowId}: ${response.content[0].text}`);
    }
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("item search emits bounded progress only when the client supplies a token", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/spaces/1")) return Response.json({ id: 1, title: "Space" });
    if (path.endsWith("/spaces/1/boards/2")) return Response.json({ id: 2, title: "Board" });
    if (path.endsWith("/spaces")) return Response.json({ data: [{ id: 1, title: "Space" }], hasMore: false });
    if (path.endsWith("/boards")) return Response.json({ data: [{ id: 2, title: "Board" }], hasMore: false });
    return Response.json({ data: [{ id: 3, title: "Item" }], hasMore: false });
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read"], serverURL: "https://example.test" });
  try {
    const progress = [];
    const response = await client.callTool({
      name: "plaky_execute_read_workflow",
      arguments: { workflowId: "items.search", input: { spaceId: 1, boardId: 2, query: "Item", limit: 10 } },
    }, { onprogress: (value) => progress.push(value) });
    assert.notEqual(response.isError, true);
    assert.ok(progress.length <= 10);
    assert.deepEqual(progress.at(-1), { progress: 1, total: 10, message: "items scanned" });
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("every mutation workflow and mutation plan resolves exact targets without writing by default", async () => {
  let writeCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if ((init?.method ?? "GET") !== "GET") writeCalls++;
    const path = new URL(url).pathname;
    if (path.endsWith("/spaces")) return Response.json({ data: [{ id: "1", title: "Space" }], hasMore: false });
    if (path.endsWith("/boards")) return Response.json({ data: [{ id: "2", title: "Board" }], hasMore: false });
    if (path.endsWith("/item-groups")) return Response.json({ data: [{ id: "4", title: "Group" }], hasMore: false });
    if (path.endsWith("/files")) return Response.json([{ id: "5", name: "old.txt" }]);
    if (path.endsWith("/items")) return Response.json({ data: [{ id: "3", title: "Item" }], hasMore: false });
    throw new Error(`unexpected dry-run path: ${path}`);
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const inputs = [
      { workflowId: "items.create", input: { spaceId: "Space", boardId: "Board", body: { title: "New" } } },
      { workflowId: "items.updateFields", input: { spaceId: "Space", boardId: "Board", updates: [{ itemId: "Item", body: { Status: "Done" } }] } },
      { workflowId: "comments.add", input: { spaceId: "Space", boardId: "Board", itemId: "Item", text: "Note" } },
      { workflowId: "itemGroups.create", input: { spaceId: "Space", boardId: "Board", body: { title: "New group", color: "#123456" } } },
      { workflowId: "itemGroups.update", input: { spaceId: "Space", boardId: "Board", itemGroupId: "Group", body: { title: "Group", ranking: "m", color: "#654321" } } },
      { workflowId: "itemFiles.upload", input: { spaceId: "Space", boardId: "Board", itemId: "Item", fileBase64: "aGk=", fileName: "note.txt", contentType: "text/plain" } },
      { workflowId: "itemFiles.update", input: { spaceId: "Space", boardId: "Board", itemId: "Item", itemFileId: "old.txt", body: { name: "new.txt" } } },
    ];
    for (const args of inputs) {
      const executed = await client.callTool({ name: "plaky_execute_mutation_workflow", arguments: args });
      assert.notEqual(executed.isError, true, `${args.workflowId}: ${executed.content[0].text}`);
      assert.equal(executed.structuredContent.dryRun, true);
      assert.equal(executed.structuredContent.input.spaceId, "1");
      assert.equal(executed.structuredContent.input.boardId, "2");
      const planned = await client.callTool({ name: "plaky_plan_mutation", arguments: args });
      assert.notEqual(planned.isError, true, `${args.workflowId}: ${planned.content[0].text}`);
      assert.equal(planned.structuredContent.dryRun, true);
      assert.equal(planned.structuredContent.input.spaceId, "1");
      assert.equal(planned.structuredContent.input.boardId, "2");
      if (args.workflowId === "itemFiles.upload") {
        assert.equal("fileBase64" in planned.structuredContent.input, false);
        assert.equal(planned.structuredContent.preview.decodedBytes, 2);
      }
    }
    assert.equal(writeCalls, 0);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("exact-ID mutation dry-runs perform no resolver I/O", async () => {
  const previousFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("exact-ID dry-run must not fetch");
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const response = await client.callTool({
      name: "plaky_execute_mutation_workflow",
      arguments: { workflowId: "items.create", input: { spaceId: "9007199254740992", boardId: 2, body: {} } },
    });
    assert.notEqual(response.isError, true, response.content?.[0]?.text);
    assert.equal(response.structuredContent.input.spaceId, "9007199254740992");
    assert.equal(response.structuredContent.input.boardId, "2");
    assert.equal(calls, 0);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("new mutation workflows return completed receipts with exact target IDs", async () => {
  let writeCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    if (method !== "GET") {
      writeCalls++;
      assert.ok(init.signal instanceof AbortSignal, `${method} ${path} must carry the MCP cancellation signal`);
      return Response.json({ id: path.endsWith("/files") ? "50" : path.endsWith("/item-groups") ? "40" : path.split("/").at(-1) }, { status: method === "POST" ? 201 : 200 });
    }
    if (path.endsWith("/spaces")) return Response.json({ data: [{ id: "1", title: "Space" }], hasMore: false });
    if (path.endsWith("/boards")) return Response.json({ data: [{ id: "2", title: "Board" }], hasMore: false });
    if (path.endsWith("/item-groups")) return Response.json({ data: [{ id: "4", title: "Group" }], hasMore: false });
    if (path.endsWith("/files")) return Response.json([{ id: "5", name: "old.txt" }]);
    if (path.endsWith("/items")) return Response.json({ data: [{ id: "3", title: "Item" }], hasMore: false });
    throw new Error(`unexpected receipt path: ${path}`);
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const inputs = [
      { workflowId: "itemGroups.create", input: { spaceId: "Space", boardId: "Board", body: { title: "New group", color: "#123456" } } },
      { workflowId: "itemGroups.update", input: { spaceId: "Space", boardId: "Board", itemGroupId: "Group", body: { title: "Group", ranking: "m", color: "#654321" } } },
      { workflowId: "itemFiles.upload", input: { spaceId: "Space", boardId: "Board", itemId: "Item", fileBase64: "aGk=", fileName: "note.txt" } },
      { workflowId: "itemFiles.update", input: { spaceId: "Space", boardId: "Board", itemId: "Item", itemFileId: "old.txt", body: { name: "new.txt" } } },
    ];
    for (const args of inputs) {
      const response = await client.callTool({
        name: "plaky_execute_mutation_workflow",
        arguments: { ...args, dryRun: false },
      });
      assert.notEqual(response.isError, true, `${args.workflowId}: ${response.content[0].text}`);
      assert.equal(response.structuredContent.workflowId, args.workflowId);
      assert.equal(response.structuredContent.status, "completed");
      assert.equal(response.structuredContent.targetIds.spaceId, "1");
      assert.equal(response.structuredContent.targetIds.boardId, "2");
    }
    assert.equal(writeCalls, inputs.length);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("curated mutation errors are ambiguous, non-retryable, and retain receipts", async () => {
  let writeCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    if (method !== "GET") {
      writeCalls++;
      return Response.json({ message: "mutation failed" }, { status: 500 });
    }
    if (path.endsWith("/spaces")) return Response.json({ data: [{ id: "1", title: "Space" }], hasMore: false });
    if (path.endsWith("/boards")) return Response.json({ data: [{ id: "2", title: "Board" }], hasMore: false });
    throw new Error(`unexpected mutation failure path: ${path}`);
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const response = await client.callTool({
      name: "plaky_execute_mutation_workflow",
      arguments: {
        workflowId: "itemGroups.create",
        input: { spaceId: "Space", boardId: "Board", body: { title: "New group", color: "#123456" } },
        dryRun: false,
      },
    });
    assert.equal(response.isError, true);
    const error = response.structuredContent.error;
    assert.equal(error.category, "api");
    assert.equal(error.retryable, false);
    assert.equal(error.attempted, true);
    assert.equal(error.mayHaveCommitted, true);
    assert.equal(error.phase, "response");
    assert.equal(error.receipts[0].status, "ambiguous");
    assert.equal(error.receipts[0].targetIds.spaceId, "1");
    assert.equal(error.receipts[0].targetIds.boardId, "2");
    assert.equal(writeCalls, 1);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("curated create without a canonical ID returns an ambiguous receipt", async () => {
  let writeCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    if (method !== "GET") {
      writeCalls++;
      return Response.json({ title: "created without id" }, { status: 201 });
    }
    if (path.endsWith("/spaces")) return Response.json({ data: [{ id: "1", title: "Space" }], hasMore: false });
    if (path.endsWith("/boards")) return Response.json({ data: [{ id: "2", title: "Board" }], hasMore: false });
    throw new Error(`unexpected missing-id path: ${path}`);
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const response = await client.callTool({
      name: "plaky_execute_mutation_workflow",
      arguments: {
        workflowId: "itemGroups.create",
        input: { spaceId: "Space", boardId: "Board", body: { title: "New group", color: "#123456" } },
        dryRun: false,
      },
    });
    assert.equal(response.isError, true);
    const error = response.structuredContent.error;
    assert.equal(error.name, "McpMutationAttemptError");
    assert.equal(error.retryable, false);
    assert.equal(error.attempted, true);
    assert.equal(error.mayHaveCommitted, true);
    assert.equal(error.receipts[0].status, "ambiguous");
    assert.equal(writeCalls, 1);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("every generated mutation operation makes at most one transport attempt", async () => {
  const mutations = metadata.operations.filter(op => op.mutation);
  assert.equal(mutations.length, 17);
  const fixtures = { title: "Group", ranking: "m", color: "#123456", name: "note.txt", text: "Note", reactions: [], itemGroupId: 4, value: "Done", userIds: [], teamIds: [] };
  const mutationCases = mutations.map(op => {
    const args = Object.fromEntries(op.parameters.filter(p => p.in === "path").map(p => [p.name, p.name.endsWith("Id") ? 1 : "Status"]));
    if (op.request.kind === "json") args.body = Object.fromEntries(op.request.requiredProperties.map(key => [key, fixtures[key]]));
    if (op.request.kind === "multipart") Object.assign(args, { fileBase64: "aGk=", fileName: "note.txt" });
    return [op.mcpName, args];
  });
  const previousFetch = globalThis.fetch;
  const { client, server } = await connectedPair({ mode: "generated", scopes: ["read", "write", "destructive"], serverURL: "https://example.test" });
  try {
    for (const [name, arguments_] of mutationCases) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        throw new TypeError("synthetic transport failure");
      };
      const response = await client.callTool({ name, arguments: arguments_ });
      assert.equal(response.isError, true, `${name} should fail in-band`);
      const error = response.structuredContent.error;
      assert.equal(error.retryable, false, `${name} must not be retryable after request start`);
      assert.equal(error.attempted, true, `${name} must record an attempt`);
      assert.equal(error.mayHaveCommitted, true, `${name} must retain ambiguity`);
      assert.equal(error.receipts.length, 1, `${name} must retain one receipt`);
      assert.equal(error.receipts[0].status, "ambiguous", `${name} must classify transport uncertainty`);
      assert.equal(calls, 1, `${name} must make one transport call`);
    }
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("generated mutation response failures remain ambiguous after headers and validation", async () => {
  const previousFetch = globalThis.fetch;
  const { client, server } = await connectedPair({ mode: "generated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const cases = [
      ["HTTP failure", async () => Response.json({ message: "server failure" }, { status: 500 }), "api"],
      ["decode failure", async () => new Response("{", { status: 201, headers: { "content-type": "application/json" } }), "decode"],
      ["missing created ID", async () => Response.json({ title: "missing id" }, { status: 201 }), "plaky"],
      ["success validation failure", async () => Response.json({ id: 1, fields: {} }, { status: 201 }), "validation"],
    ];
    for (const [label, responseFactory, category] of cases) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return responseFactory();
      };
      const response = await client.callTool({
        name: "plaky_create_item",
        arguments: { spaceId: 1, boardId: 2, body: {} },
      });
      assert.equal(response.isError, true, label);
      const error = response.structuredContent.error;
      assert.equal(error.category, category, label);
      assert.equal(error.retryable, false, label);
      assert.equal(error.attempted, true, label);
      assert.equal(error.mayHaveCommitted, true, label);
      assert.equal(error.receipts[0].status, "ambiguous", label);
      assert.equal(calls, 1, label);
    }
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("direct item and comment workflows forward the MCP cancellation signal", async () => {
  const signals = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if ((init?.method ?? "GET") !== "GET") {
      signals.push(init.signal);
      return Response.json({ id: "9", title: "created" }, { status: path.endsWith("/items") ? 201 : 200 });
    }
    if (path.endsWith("/spaces")) return Response.json({ data: [{ id: "1", title: "Space" }], hasMore: false });
    if (path.endsWith("/boards")) return Response.json({ data: [{ id: "2", title: "Board" }], hasMore: false });
    if (path.endsWith("/items")) return Response.json({ data: [{ id: "3", title: "Item" }], hasMore: false });
    throw new Error(`unexpected cancellation path: ${path}`);
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    for (const arguments_ of [
      { workflowId: "items.create", input: { spaceId: "Space", boardId: "Board", body: { title: "New" } }, dryRun: false },
      { workflowId: "comments.add", input: { spaceId: "Space", boardId: "Board", itemId: "Item", text: "Note" }, dryRun: false },
    ]) {
      const response = await client.callTool({ name: "plaky_execute_mutation_workflow", arguments: arguments_ });
      assert.notEqual(response.isError, true, `${arguments_.workflowId}: ${response.content[0].text}`);
    }
    assert.equal(signals.length, 2);
    assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("workflow schemas reject conflicting compatibility aliases before fetch", async () => {
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls++; throw new Error("conflicting aliases must not fetch"); };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const response = await client.callTool({
      name: "plaky_execute_mutation_workflow",
      arguments: { workflowId: "items.create", input: { space: "One", spaceId: "Two", boardId: "Board", body: {} } },
    });
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /conflicting inputs/i);
    assert.equal(fetchCalls, 0);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("workflow schemas reject missing IDs/body/query, wrong types, and unknown fields before fetch", async () => {
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error("invalid workflow must not fetch");
  };
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read", "write"], serverURL: "https://example.test" });
  try {
    const invalid = [
      ["plaky_execute_read_workflow", { workflowId: "items.search", input: { boardId: 2, query: "x" } }],
      ["plaky_execute_read_workflow", { workflowId: "items.search", input: { spaceId: 1, boardId: 2 } }],
      ["plaky_execute_read_workflow", { workflowId: "comments.thread", input: { spaceId: 1, boardId: 2, itemId: false } }],
      ["plaky_execute_mutation_workflow", { workflowId: "items.create", input: { spaceId: 1, boardId: 2 } }],
      ["plaky_execute_mutation_workflow", { workflowId: "comments.add", input: { spaceId: 1, boardId: 2, itemId: 3, text: "x", extra: true } }],
      ["plaky_execute_mutation_workflow", { workflowId: "items.create", input: { spaceId: 1, boardId: 2, itemId: 3, body: {} } }],
    ];
    for (const [name, args] of invalid) {
      const response = await client.callTool({ name, arguments: args });
      assert.equal(response.isError, true, `${name} should reject ${JSON.stringify(args)}`);
    }
    assert.equal(fetchCalls, 0);
  } finally {
    await server.close();
    globalThis.fetch = previousFetch;
  }
});

test("plan mutation accepts only mutation workflow IDs", async () => {
  const { client, server } = await connectedPair({ mode: "curated", scopes: ["read"] });
  try {
    const response = await client.callTool({ name: "plaky_plan_mutation", arguments: { workflowId: "workspace.map", input: {} } });
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /workflowId|invalid/i);
  } finally {
    await server.close();
  }
});

async function session(t, fetch, options = {}) {
  if (fetch) t.mock.method(globalThis, "fetch", fetch);
  const pair = await connectedPair({ serverURL: "https://example.test", ...options });
  t.after(() => pair.server.close());
  return pair.client;
}

const item = { spaceId: 1, boardId: 2, itemId: 3 };

function workflow(client, tool, workflowId, input, options = {}) {
  return client.callTool({ name: tool, arguments: { workflowId, input, ...options } });
}

const plan = "plaky_plan_mutation";
const execute = "plaky_execute_mutation_workflow";
const read = "plaky_execute_read_workflow";

test("all modes list the exact curated and metadata operations over the protocol", async t => {
  const curated = ["plaky_workspace_context", "plaky_find", "plaky_search_docs", plan, execute, read];
  const generated = metadata.operations.map(op => op.mcpName);
  assert.equal(generated.length, 35);
  for (const [mode, expected] of Object.entries({ curated, generated, all: [...curated, ...generated] })) {
    const client = await session(t, undefined, { mode });
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), expected.toSorted());
  }
});

test("resources list, template and index link to readable local docs", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected network access"); });
  const client = await session(t);
  const { resources } = await client.listResources();
  assert.ok(resources.some(resource => resource.uri === "plaky://docs/index"));
  const templates = await client.listResourceTemplates();
  assert.ok(templates.resourceTemplates.some(template => template.uriTemplate === "plaky://docs/{slug}"));
  const index = await client.readResource({ uri: "plaky://docs/index" });
  const entries = JSON.parse(index.contents[0].text);
  for (const name of ["op:getSubscriptions", "wf:items.moveToGroup", "guide:docs/live-smoke.md"]) {
    const entry = entries.find(resource => resource.name === name);
    assert.ok(resources.some(resource => resource.uri === entry.uri));
    const result = await client.readResource({ uri: entry.uri });
    assert.equal(result.contents[0].uri, entry.uri);
    assert.ok(result.contents[0].text.length > 10);
  }
  await assert.rejects(client.readResource({ uri: "plaky://docs/missing" }), /unknown|not found/i);
  assert.equal(fetch.mock.callCount(), 0);
});

test("subscriber reads, destructive replacement plans, and PUT receipts use exact IDs", async t => {
  const calls = [];
  const exact = "9223372036854775807";
  const client = await session(t, (url, init) => {
    assert.equal(new URL(url).pathname, "/v1/public/spaces/1/boards/2/items/3/subscriptions");
    calls.push(init.method);
    if (init.method === "GET") return Response.json({
      users: [{ id: 7, name: "Ada", extra: "omit" }, { id: exact }],
      teams: [{ id: 9, title: "Test team", extra: "omit" }],
    });
    assert.equal(init.method, "PUT");
    assert.match(init.body, /"userIds":\[9223372036854775807,8\]/);
    assert.deepEqual(JSON.parse(init.body).teamIds, []);
    return new Response(null, { status: 200 });
  });
  assert.deepEqual((await workflow(client, read, "items.getSubscriptions", item)).structuredContent, {
    users: [{ id: "7", name: "Ada" }, { id: exact }], teams: [{ id: "9", title: "Test team" }],
  });
  const { tools } = await client.listTools();
  const requirements = node => node === null || typeof node !== "object" ? []
    : [...(node.properties?.userIds ? [node.required] : []), ...Object.values(node).flatMap(requirements)];
  for (const tool of [plan, execute]) {
    assert.deepEqual(requirements(tools.find(({ name }) => name === tool).inputSchema), [["userIds", "teamIds"]], tool);
  }
  const desired = { ...item, userIds: [exact, 8], teamIds: [] };
  const preview = (await workflow(client, plan, "items.overrideSubscriptions", desired)).structuredContent;
  assert.equal(preview.destructive, true);
  assert.deepEqual(preview.requiredScopes, ["read", "write", "destructive"]);
  assert.deepEqual(preview.input, { spaceId: "1", boardId: "2", itemId: "3", userIds: [exact, "8"], teamIds: [] });
  assert.deepEqual(preview.preview.current, { userIds: ["7", exact], teamIds: ["9"] });
  assert.deepEqual(preview.preview.desired, { userIds: [exact, "8"], teamIds: [] });
  assert.deepEqual(preview.preview.additions, { userIds: ["8"], teamIds: [] });
  assert.deepEqual(preview.preview.removals, { userIds: ["7"], teamIds: ["9"] });
  assert.equal(preview.preview.clearsAll, false);
  const clear = await workflow(client, execute, "items.overrideSubscriptions", { ...item, userIds: [], teamIds: [] });
  assert.equal(clear.structuredContent.preview.clearsAll, true);
  for (const incomplete of [{ userIds: [] }, { teamIds: [] }]) {
    assert.equal((await workflow(client, execute, "items.overrideSubscriptions", { ...item, ...incomplete }, { dryRun: false })).isError, true);
  }
  const limited = await session(t, undefined, { scopes: ["read", "write"] });
  const denied = await workflow(limited, execute, "items.overrideSubscriptions", desired, { dryRun: false });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /destructive scope/);
  const result = (await workflow(client, execute, "items.overrideSubscriptions", preview.input, { dryRun: false })).structuredContent;
  assert.deepEqual(result.result, { ok: true, userIds: [exact, "8"], teamIds: [] });
  assert.equal(result.receipts[0].status, "completed");
  assert.deepEqual(calls, ["GET", "GET", "GET", "PUT"]);
});

test("move plan resolves a board group by title and PATCH returns group and receipt", async t => {
  const calls = [];
  const client = await session(t, (url, init) => {
    const path = new URL(url).pathname;
    calls.push([init.method, path]);
    if (path === "/v1/public/spaces/1/boards/2/item-groups") {
      return Response.json({ data: [{ id: 5, title: "Done" }], hasMore: false });
    }
    assert.equal(path, "/v1/public/spaces/1/boards/2/items/3/group");
    assert.deepEqual(JSON.parse(init.body), { itemGroupId: 5 });
    return Response.json({ id: 3, title: "Item", group: 5 });
  });
  const args = { ...item, itemGroup: "Done" };
  const preview = (await workflow(client, plan, "items.moveToGroup", args)).structuredContent;
  assert.deepEqual(preview.input, { spaceId: "1", boardId: "2", itemId: "3", itemGroupId: "5" });
  assert.deepEqual(preview.preview.destination, { id: "5", title: "Done" });
  assert.match(preview.note, /appended to the end/);
  const result = (await workflow(client, execute, "items.moveToGroup", preview.input, { dryRun: false })).structuredContent;
  assert.equal(result.receipts[0].targetIds.itemGroupId, "5");
  assert.equal(result.result.group, 5);
  assert.deepEqual(calls.map(([method]) => method), ["GET", "PATCH"]);
});

test("item creation preserves omitted, empty and exact subscriber arrays in plans and writes", async t => {
  const bodies = [];
  const client = await session(t, (_url, init) => {
    bodies.push(init.body);
    return Response.json({ id: 11 }, { status: 201 });
  });
  const variants = [{}, { subscribedUserIds: [], subscribedTeamIds: [] }, { subscribedUserIds: [1, "9007199254740993"] }];
  for (const body of variants) {
    const args = { spaceId: 1, boardId: 2, body };
    const expected = body.subscribedUserIds?.length ? { subscribedUserIds: ["1", "9007199254740993"] } : body;
    assert.deepEqual((await workflow(client, plan, "items.create", args)).structuredContent.input.body, expected);
    assert.equal((await workflow(client, execute, "items.create", args, { dryRun: false })).structuredContent.status, "completed");
    if (body.subscribedUserIds?.length) {
      assert.equal(bodies.at(-1), '{"subscribedUserIds":[1,9007199254740993]}');
    } else {
      assert.deepEqual(JSON.parse(bodies.at(-1)), body);
    }
  }
});

test("resolver failure stays in preflight with zero writes", async t => {
  const methods = [];
  const client = await session(t, (_url, init) => {
    methods.push(init.method);
    return Response.json({ message: "Space not found" }, { status: 404 });
  });
  const response = await workflow(client, execute, "items.create", { space: "Missing", board: "Board", body: {} }, { dryRun: false });
  assert.equal(response.isError, true);
  const { attempted, phase, mayHaveCommitted } = response.structuredContent.error;
  assert.deepEqual({ attempted, phase, mayHaveCommitted }, { attempted: false, phase: "preflight", mayHaveCommitted: false });
  assert.deepEqual(response.structuredContent.error.receipts, []);
  assert.deepEqual(methods, ["GET"]);
});

test("a committed create exceeding the MCP limit returns only its bounded receipt", async t => {
  let writes = 0;
  const client = await session(t, () => {
    writes++;
    return Response.json({ id: "9007199254740992", title: "x".repeat(1048576) }, { status: 201 });
  });
  const response = await client.callTool({ name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} } });
  assert.equal(response.isError, true);
  const error = response.structuredContent.error;
  assert.equal(error.code, "response-too-large");
  assert.equal(error.attempted, true);
  assert.equal(error.phase, "completed");
  assert.equal(error.mayHaveCommitted, false);
  assert.equal(error.retryable, false);
  assert.equal(error.receipts[0].targetIds.itemId, "9007199254740992");
  assert.equal(error.receipts[0].status, "completed");
  assert.ok(JSON.stringify(response).length < 4096);
  assert.equal(writes, 1);
});

test("find scans 150 distinct records and resumes at item 151 with a fixed page size", async t => {
  const pages = [];
  const client = await session(t, url => {
    const { pathname, searchParams } = new URL(url);
    if (!pathname.endsWith("/items")) return Response.json({ id: pathname.split("/").at(-1) });
    const size = Number(searchParams.get("pageSize"));
    const page = Number(searchParams.get("page"));
    pages.push([page, size]);
    const start = (page - 1) * size;
    return Response.json({ data: Array.from({ length: Math.min(size, 200 - start) }, (_, i) => ({ id: 1 + start + i, title: "match" })), hasMore: start + size < 200 });
  });
  const args = { type: "item", spaceId: 1, boardId: 2, query: "match", limit: 150 };
  const first = (await client.callTool({ name: "plaky_find", arguments: args })).structuredContent;
  assert.deepEqual(first.data.map(record => record.id), Array.from({ length: 150 }, (_, i) => i + 1));
  assert.deepEqual(first.continuation, { page: 2, index: 50 });
  const rest = (await client.callTool({ name: "plaky_find", arguments: { ...args, limit: 75, cursor: first.continuation } })).structuredContent;
  assert.equal(rest.complete, true);
  assert.deepEqual(rest.data.map(record => record.id), Array.from({ length: 50 }, (_, i) => i + 151));
  assert.deepEqual(pages, [[1, 100], [2, 100], [2, 100]]);
  for (const invalid of [{ type: "board", query: "q" }, { type: "item", spaceId: 1, query: "q" }, { ...args, limit: 1001 }]) {
    assert.equal((await client.callTool({ name: "plaky_find", arguments: invalid })).isError, true);
  }
});

test("comment threads report client-side truncation for zero, partial and exact limits", async t => {
  const client = await session(t, () => Response.json([{ id: 1 }, { id: 2 }]));
  for (const limit of [0, 1, 2, 3]) {
    const result = (await workflow(client, read, "comments.thread", { ...item, limit })).structuredContent;
    assert.equal(result.data.length, Math.min(limit, 2));
    assert.equal(result.hasMore, limit < 2);
    assert.equal(result.truncated, limit < 2);
  }
});

test("bulk plan counts writes and rejects duplicate canonical IDs and oversized batches before dispatch", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected request"); });
  const client = await session(t);
  const args = ids => ({ spaceId: 1, boardId: 2, updates: ids.map(itemId => ({ itemId, body: {} })) });
  const preview = (await workflow(client, plan, "items.bulkUpdate", args([1, 2]))).structuredContent;
  assert.equal(preview.writeCount, 2);
  assert.match(preview.note, /2 writes/);
  for (const ids of [[1, "1"], Array.from({ length: 101 }, (_, i) => i)]) {
    const result = await workflow(client, execute, "items.bulkUpdate", args(ids), { dryRun: false });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /duplicate|100/i);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("sensitive download errors omit signed capabilities from every field", async t => {
  const capability = "https://download.example.test/file?signature=opaque-test";
  const client = await session(t, () => Response.json({ message: capability, code: capability }, {
    status: 403, headers: { "x-request-id": capability },
  }));
  const response = await client.callTool({ name: "plaky_get_item_file_download", arguments: { ...item, itemFileId: 4 } });
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent.error.status, 403);
  assert.ok(!JSON.stringify(response).includes("opaque-test"));
});

test("output validation, compaction and SDK size errors retain the completed mutation receipt", async t => {
  const tool = selectTools("generated").find(tool => tool.name === "plaky_create_item");
  const original = tool.handler;
  const client = await session(t, () => Response.json({ id: 12 }, { status: 201 }));
  await client.listTools();
  const fail = t.mock.method(tool, "handler");
  for (const failure of ["outputSchema", "compaction", "SDK limit"]) {
    fail.mock.mockImplementation(async (args, ctx) => {
      await original(args, ctx);
      if (failure === "compaction") return ctx.respond(null, { compactKind: "workspace" });
      if (failure === "SDK limit") throw new PlakyOutputLimitError("bytes", 12);
      return ctx.respond({ unexpected: true });
    });
    const result = await client.callTool({ name: tool.name, arguments: { spaceId: 1, boardId: 2, body: {} } });
    assert.equal(result.isError, true, failure);
    const error = result.structuredContent.error;
    assert.deepEqual([error.attempted, error.mayHaveCommitted, error.retryable, error.phase], [true, false, false, "completed"]);
    assert.deepEqual(error.receipts.map(r => [r.status, r.targetIds.itemId]), [["completed", "12"]]);
    assert.equal(JSON.stringify(result).includes("unexpected"), false);
  }
});

test("quoted exports return resumable chunks inside the MCP envelope budget", async t => {
  const title = '"'.repeat(8000);
  const client = await session(t, url => {
    const path = new URL(url).pathname;
    if (!path.endsWith("/items")) return Response.json({ id: path.split("/").at(-1) });
    return Response.json({ data: Array.from({ length: 80 }, (_, i) => ({ id: i + 1, title })), hasMore: false });
  });
  const args = { spaceId: 1, boardId: 2, maxBytes: 1048576 };
  const result = await workflow(client, read, "export.items", args);
  assert.notEqual(result.isError, true);
  const chunk = result.structuredContent;
  assert.ok(chunk.bytes <= 128 * 1024 && chunk.returned > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1048576);
  assert.deepEqual(chunk.nextCursor, { page: 1, index: chunk.returned });
  const next = await workflow(client, read, "export.items", { ...args, cursor: chunk.nextCursor });
  assert.equal(JSON.parse(next.structuredContent.body.split("\n")[0]).id, chunk.returned + 1);
});

test("invalid arguments cannot produce unbounded validation messages", async t => {
  const client = await session(t);
  const args = { ...item, userIds: Array(300).fill(false), teamIds: [], ["extra".repeat(3000)]: true };
  const result = await workflow(client, execute, "items.overrideSubscriptions", args);
  assert.equal(result.isError, true);
  assert.ok(Buffer.byteLength(result.content[0].text) < 4096);
});

test("invalid subscription IDs fail raw and curated mutation preflight without fetching", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected fetch"); });
  const client = await session(t);
  const body = { userIds: ["x"], teamIds: [] };
  for (const [name, args, operation] of [
    ["plaky_override_subscriptions", { ...item, body }, "overrideSubscriptions"],
    [execute, { workflowId: "items.overrideSubscriptions", input: { ...item, ...body }, dryRun: false }, "items.overrideSubscriptions"],
  ]) {
    const result = await client.callTool({ name, arguments: args });
    const error = result.structuredContent.error;
    assert.equal(result.isError, true);
    assert.deepEqual([error.phase, error.attempted, error.mayHaveCommitted, error.retryable], ["preflight", false, false, false]);
    assert.equal(error.receipts.length, 1);
    assert.deepEqual([error.receipts[0].operation, error.receipts[0].status, error.receipts[0].attempted], [operation, "failed", false]);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("raw write HTTP rejections and uncertain responses each retain one dispatch", async t => {
  let status;
  let calls = 0;
  const client = await session(t, () => {
    calls++;
    return Response.json({}, { status, headers: { "x-request-id": "test-request" } });
  });
  for (const [code, outcome] of [[400, "failed"], [403, "failed"], [409, "failed"], [408, "ambiguous"], [429, "ambiguous"], [501, "ambiguous"], [503, "ambiguous"]]) {
    status = code;
    const before = calls;
    const result = await client.callTool({ name: "plaky_delete_item", arguments: item });
    const error = result.structuredContent.error;
    assert.equal(calls - before, 1);
    assert.deepEqual([error.status, error.requestId, error.phase, error.retryable], [code, "test-request", "response", false]);
    assert.deepEqual([error.attempted, error.mayHaveCommitted, error.receipts[0].status], [true, outcome === "ambiguous", outcome]);
  }
});

test("upload plans bind execution to the original bytes without disclosing them", async t => {
  const writes = [];
  const client = await session(t, async (url, init) => {
    writes.push([new URL(url).pathname, init.method, await init.body.get("file").text()]);
    return Response.json({ id: 7 }, { status: 201 });
  });
  const fileBase64 = "aGk=";
  const result = (await workflow(client, plan, "itemFiles.upload", { ...item, fileName: "note.txt", fileBase64 })).structuredContent;
  assert.deepEqual(result.input, {
    spaceId: "1", boardId: "2", itemId: "3", fileName: "note.txt", contentType: "application/octet-stream",
    sha256: "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4",
  });
  assert.deepEqual(result.preview, { decodedBytes: 2, mediaType: "application/octet-stream" });
  assert.equal(JSON.stringify(result).includes(fileBase64), false);
  const mismatch = await workflow(client, execute, "itemFiles.upload", { ...result.input, fileBase64: "aGE=" }, { dryRun: false });
  assert.equal(mismatch.structuredContent.error.attempted, false);
  assert.match(mismatch.content[0].text, /digest differs/i);
  assert.deepEqual(writes, []);
  const match = await workflow(client, execute, "itemFiles.upload", { ...result.input, fileBase64 }, { dryRun: false });
  assert.equal(match.structuredContent.status, "completed");
  assert.deepEqual(writes, [["/v1/public/spaces/1/boards/2/items/3/files", "POST", "hi"]]);
});

test("an upload media type with a character outside printable ASCII is refused in preflight, never sent as octet-stream", async t => {
  const sent = [];
  const client = await session(t, async (_url, init) => {
    sent.push(init.body.get("file").type);
    return Response.json({ id: 7 }, { status: 201 });
  });
  const upload = { ...item, fileName: "note.txt", fileBase64: "aGk=" };
  const refusal = ["validation", "invalid-media-type", "contentType", false, false, "preflight", ["failed"]];
  const summary = ({ error }) => [error.category, error.code, error.path, error.attempted, error.mayHaveCommitted, error.phase,
    error.receipts.map(receipt => receipt.status)];
  for (const contentType of ['text/plain; name="café"', "téxt/plain", 'text/plain; name="a\ud800"', "text/plain\u0085", "\u00a0text/plain", "text/plain\ufeff", "text/plain;\u2003a=b"]) {
    const label = JSON.stringify(contentType);
    const raw = await client.callTool({ name: "plaky_upload_item_file", arguments: { ...upload, contentType } });
    assert.deepEqual(summary(raw.structuredContent), refusal, label);
    const planned = await workflow(client, plan, "itemFiles.upload", { ...upload, contentType });
    assert.equal(planned.isError, true, label);
    assert.deepEqual([planned.structuredContent.error.code, planned.structuredContent.error.path, planned.structuredContent.input],
      ["invalid-media-type", "contentType", undefined], label);
    for (const dryRun of [true, false]) {
      assert.deepEqual(summary((await workflow(client, execute, "itemFiles.upload", { ...upload, contentType }, { dryRun })).structuredContent), refusal, label);
    }
  }
  assert.deepEqual(sent, []);
  const accepted = await client.callTool({ name: "plaky_upload_item_file", arguments: { ...upload, contentType: " Text/Plain; Charset=UTF-8 " } });
  assert.equal(accepted.structuredContent.receipts[0].status, "completed");
  assert.deepEqual(sent, ["text/plain;charset=utf-8"]);
  const planned = (await workflow(client, plan, "itemFiles.upload", { ...upload, contentType: 'Text/Plain; Note="A b"' })).structuredContent;
  assert.deepEqual([planned.input.contentType, planned.preview.mediaType], Array(2).fill('text/plain;note="a b"'));
  await workflow(client, execute, "itemFiles.upload", { ...upload, contentType: 'Text/Plain; Note="A b"' }, { dryRun: false });
  assert.equal(sent.at(-1), planned.preview.mediaType);
});

test("subscription reads and previews preserve absent arrays and reject invalid values", async t => {
  let payload;
  const client = await session(t, () => Response.json(payload));
  const desired = { ...item, userIds: [], teamIds: [] };
  for (const [source, expected, current] of [
    [{}, {}, {}],
    [{ users: [] }, { users: [] }, { userIds: [] }],
    [{ teams: [{ id: 4 }] }, { teams: [{ id: "4" }] }, { teamIds: ["4"] }],
  ]) {
    payload = source;
    assert.deepEqual((await workflow(client, read, "items.getSubscriptions", item)).structuredContent, expected);
    const preview = (await workflow(client, plan, "items.overrideSubscriptions", desired)).structuredContent.preview;
    assert.deepEqual(preview.current, current);
    assert.deepEqual(preview.removals, current);
    assert.deepEqual(Object.keys(preview.additions), Object.keys(current));
  }
  for (const invalid of [{ users: null }, { teams: {} }]) {
    payload = invalid;
    assert.equal((await workflow(client, read, "items.getSubscriptions", item)).isError, true);
    assert.equal((await workflow(client, plan, "items.overrideSubscriptions", desired)).isError, true);
  }
});

test("bulk execution replays canonical plan inputs and preserves receipts on an uncertain write", async t => {
  const methods = [];
  const client = await session(t, (url, init) => {
    methods.push(init.method);
    const path = new URL(url).pathname;
    if (init.method === "GET") {
      const lists = { spaces: ["Space"], boards: ["Board"], items: ["First", "Second", "Third"] };
      return Response.json({ data: lists[path.split("/").at(-1)].map((title, i) => ({ id: i + 1, title })), hasMore: false });
    }
    assert.equal(init.method, "PATCH");
    return path.endsWith("/2/fields") ? Response.json({}, { status: 429 }) : Response.json({});
  });
  const input = { space: "Space", board: "Board", updates: ["First", "Second", "Third"].map(itemId => ({ itemId, body: { Status: "Done" } })) };
  const planned = (await workflow(client, plan, "items.bulkUpdate", input)).structuredContent;
  assert.deepEqual(planned.input, { spaceId: "1", boardId: "1", updates: ["1", "2", "3"].map(itemId => ({ itemId, body: { Status: "Done" } })) });
  assert.deepEqual(methods, ["GET", "GET", "GET"]);
  const result = await workflow(client, execute, "items.bulkUpdate", planned.input, { dryRun: false });
  assert.deepEqual(methods.slice(3), ["PATCH", "PATCH"]);
  const { receipts, retryable } = result.structuredContent.error;
  assert.equal(retryable, false);
  assert.deepEqual(receipts.map(r => [r.index, r.targetIds.itemId, r.status, r.attempted, r.mayHaveCommitted]),
    [[0, "1", "completed", true, false], [1, "2", "ambiguous", true, true], [2, "3", "planned", false, false]]);
});

test("find and items.search deliver the same compact page, continuation, and progress", async t => {
  const client = await session(t, url => {
    assert.equal(new URL(url).searchParams.get("pageSize"), "100");
    const record = { id: 1, title: "First", fields: [{ value: "match" }], extra: "omit" };
    return Response.json({ data: [record, { id: 2, title: "Second" }], hasMore: false });
  });
  const input = { spaceId: 1, boardId: 2, query: "match", limit: 1 };
  const expected = { data: [{ id: 1, title: "First" }], scanned: 1, matched: 1, complete: false, truncated: true, continuation: { page: 1, index: 1 }, nextPage: 1 };
  for (const [name, args] of [["plaky_find", { type: "item", ...input }], [read, { workflowId: "items.search", input }]]) {
    const progress = [];
    const result = await client.callTool({ name, arguments: args }, { onprogress: value => progress.push(value) });
    assert.deepEqual(result.structuredContent, expected);
    assert.deepEqual(progress, [{ progress: 1, total: 1, message: "items scanned" }]);
  }
});

test("find advertises and enforces search scopes and scans groups in pages of 100", async t => {
  const paths = [];
  const client = await session(t, url => {
    const { pathname, searchParams } = new URL(url);
    paths.push([pathname, searchParams.get("pageSize")]);
    return Response.json({ data: [{ id: 4, title: "Done", color: "#112233", extra: "omit" }], hasMore: false });
  });
  const find = (await client.listTools()).tools.find(tool => tool.name === "plaky_find");
  const validate = new AjvJsonSchemaValidator().getValidator(find.inputSchema);
  for (const [type, ids, valid] of [
    ["space", {}, true], ["user", {}, true], ["team", {}, true], ["board", {}, false], ["board", { spaceId: 1 }, true],
    ["item", { spaceId: 1 }, false], ["group", { boardId: 2 }, false], ["group", { spaceId: 1 }, false],
    ["group", { spaceId: 1, boardId: 2 }, true],
  ]) {
    const args = { type, query: "Done", ...ids };
    assert.equal(validate(args).valid, valid);
    if (!valid) assert.equal((await client.callTool({ name: find.name, arguments: args })).isError, true);
  }
  const result = await client.callTool({ name: find.name, arguments: { type: "group", query: "done", spaceId: 1, boardId: 2 } });
  assert.deepEqual(result.structuredContent.data, [{ id: 4, title: "Done", color: "#112233" }]);
  assert.deepEqual(paths, [["/v1/public/spaces/1/boards/2/item-groups", "100"]]);
});

test("boards.describe states the groups of a board and what each field accepts", async t => {
  const paths = [];
  const client = await session(t, url => {
    const { pathname } = new URL(url);
    paths.push(pathname);
    if (pathname === "/v1/public/spaces") return Response.json({ data: [{ id: 1, title: "Ops" }], hasMore: false });
    if (pathname === "/v1/public/spaces/1/boards") return Response.json({ data: [{ id: 2, title: "Roadmap" }], hasMore: false });
    assert.equal(pathname, "/v1/public/spaces/1/boards/2");
    return Response.json({
      id: 2, title: "Roadmap", description: "omit",
      groups: [{ id: "9223372036854775807", title: "Done", color: "#112233", ranking: "0|a" }],
      fields: [
        { id: 4, key: "status-1", name: "Status", type: "STATUS", configuration: { values: [{ key: "0", title: "Open", color: "red" }] } },
        { id: 5, key: "dependency-1", name: "Blocked by", type: "DEPENDENCY", configuration: {} },
      ],
    });
  });
  const expected = {
    id: 2, title: "Roadmap",
    groups: [{ id: "9223372036854775807", title: "Done" }],
    fields: [
      { key: "status-1", name: "Status", type: "STATUS", writable: true, nullable: false, input: "One option, by key or title.", example: "Open", options: [{ key: "0", title: "Open" }] },
      { key: "dependency-1", name: "Blocked by", type: "DEPENDENCY", writable: false, nullable: false, input: "The API accepts no value for this type." },
    ],
  };
  for (const input of [{ spaceId: 1, boardId: 2 }, { space: "Ops", board: "Roadmap" }]) {
    assert.deepEqual((await workflow(client, read, "boards.describe", input)).structuredContent, expected);
  }
  assert.deepEqual(paths.filter(path => path.endsWith("/boards/2")).length, 2);
  for (const input of [{ spaceId: 1 }, { boardId: 2 }, { spaceId: 1, boardId: 2, itemId: 3 }]) {
    assert.equal((await workflow(client, read, "boards.describe", input)).isError, true);
  }
});

test("boards.describe reports a board whose lists break the contract as a response it cannot decode", async t => {
  let stored;
  const client = await session(t, () => Response.json({ id: 2, title: "Roadmap", ...stored }));
  const describe = async lists => {
    stored = lists;
    return (await workflow(client, read, "boards.describe", { spaceId: 1, boardId: 2 })).structuredContent;
  };
  for (const lists of [{ groups: {} }, { groups: [null] }, { groups: [4] }, { fields: {} }, { fields: "none" }]) {
    const { error } = await describe(lists);
    assert.deepEqual([error.category, error.message], ["decode", "Invalid getBoard response at /."], JSON.stringify(lists));
  }
  for (const lists of [{}, { groups: null, fields: null }, { groups: [], fields: [null, {}] }]) {
    assert.deepEqual(await describe(lists), { id: 2, title: "Roadmap", groups: [], fields: [] });
  }
});

test("items.get returns one item with its field values and option labels", async t => {
  const queries = [];
  const stored = {
    id: "9223372036854775807", title: "Invoice", group: { id: 4, title: "Open" }, commentCount: 1,
    fields: [{ key: "status-1", title: "Status", type: "STATUS", value: { key: "3", label: "Done", color: "#2E7D32" } }, { key: "number-1", type: "NUMBER", value: null }],
  };
  const client = await session(t, url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/v1/public/spaces/1/boards/2/items") return Response.json({ data: [{ id: 3, title: "Invoice" }], hasMore: false });
    assert.equal(pathname, "/v1/public/spaces/1/boards/2/items/3");
    queries.push(searchParams.get("expand"));
    return Response.json(stored);
  });
  assert.deepEqual((await workflow(client, read, "items.get", item)).structuredContent, stored);
  assert.deepEqual((await workflow(client, read, "items.get", { spaceId: 1, boardId: 2, itemId: "Invoice" })).structuredContent, stored);
  assert.deepEqual(queries, ["fields,group", "fields,group"]);
  assert.equal((await workflow(client, read, "items.get", { spaceId: 1, boardId: 2 })).isError, true);
});

test("a cancelled read aborts the request it waits for", { timeout: 30_000 }, async t => {
  const board = { spaceId: 1, boardId: 2 };
  let asked;
  const client = await session(t, (url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    asked({ path: new URL(url).pathname, signal: init.signal });
  }), { scopes: ["read"] });
  const inputs = {
    "workspace.map": {}, "items.search": { ...board, query: "x" }, "boards.describe": board, "items.get": item,
    "items.getSubscriptions": item, "comments.thread": item, "export.items": { ...board, format: "jsonl" },
  };
  assert.deepEqual(Object.keys(inputs).sort(), [...READ_WORKFLOW_IDS].sort());
  const calls = [
    ...Object.entries(inputs).map(([workflowId, input]) => ({ name: read, arguments: { workflowId, input } })),
    ...["space", "board", "item", "group", "user", "team"].map(type => ({ name: "plaky_find", arguments: { type, query: "x", ...board } })),
  ];
  for (const call of calls) {
    const label = JSON.stringify(call.arguments);
    const controller = new AbortController();
    const request = new Promise(resolve => { asked = resolve; });
    const answer = client.callTool(call, { signal: controller.signal }).catch(error => error);
    const { signal } = await Promise.race([request, answer.then(result => assert.fail(`${label}: ${result.message ?? JSON.stringify(result)}`))]);
    assert.equal(signal.aborted, false, label);
    controller.abort();
    await answer;
    while (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 5));
  }
});

test("find searches users and teams without a space", async t => {
  const pages = [];
  const client = await session(t, url => {
    const { pathname, searchParams } = new URL(url);
    pages.push([pathname, searchParams.get("page"), searchParams.get("pageSize")]);
    return pathname === "/v1/public/users"
      ? Response.json({ data: [
        { id: 7, name: "Ada", email: "ada@example.com", type: "MEMBER", status: "ACTIVE", photoUrl: "omit", timezone: "omit" },
        { id: 8, name: "Grace", email: "hopper@example.com", type: "ADMIN", status: "PENDING" },
      ], hasMore: false })
      : Response.json({ data: [{ id: 9, title: "Everyone", allUsersTeam: true, members: [7, 8], iconUrl: "omit" }], hasMore: false });
  });
  const search = async (type, query, rest) => (await client.callTool({ name: "plaky_find", arguments: { type, query, ...rest } })).structuredContent;
  const ada = { id: 7, name: "Ada", email: "ada@example.com", type: "MEMBER", status: "ACTIVE" };
  assert.deepEqual(await search("user", "ADA@"), { data: [ada], scanned: 2, matched: 1, complete: true, truncated: false });
  assert.deepEqual((await search("user", "ada")).data, [ada]);
  assert.deepEqual((await search("user", "grace")).data.map(({ id }) => id), [8]);
  assert.deepEqual((await search("user", "member")).data, []);
  assert.deepEqual((await search("team", "every")).data, [{ id: 9, title: "Everyone", allUsersTeam: true }]);
  assert.equal((await search("user", "ada", { includeRaw: true })).raw.data[0].timezone, "omit");
  assert.deepEqual(pages, [...Array(4).fill(["/v1/public/users", "1", "100"]), ["/v1/public/teams", "1", "100"], ["/v1/public/users", "1", "100"]]);
});

test("find starts each type of search at its cursor and stops it at its limit", async t => {
  const pages = [];
  const client = await session(t, url => {
    const { pathname, searchParams } = new URL(url);
    pages.push([pathname, searchParams.get("page")]);
    return Response.json({ data: [10, 11, 12].map(id => ({ id, title: "Match", name: "Match" })), hasMore: true });
  });
  const board = "/v1/public/spaces/1/boards/2";
  for (const [type, scope, path] of [
    ["space", {}, "/v1/public/spaces"], ["user", {}, "/v1/public/users"], ["team", {}, "/v1/public/teams"],
    ["board", { spaceId: 1 }, "/v1/public/spaces/1/boards"],
    ["group", { spaceId: 1, boardId: 2 }, `${board}/item-groups`], ["item", { spaceId: 1, boardId: 2 }, `${board}/items`],
  ]) {
    const { structuredContent: found } = await client.callTool({
      name: "plaky_find", arguments: { type, query: "match", ...scope, limit: 1, cursor: { page: 3, index: 1 } },
    });
    assert.deepEqual([found.data.map(({ id }) => id), found.scanned, found.matched, found.continuation], [[11], 1, 1, { page: 3, index: 2 }], type);
    assert.deepEqual(pages.splice(0), [[path, "3"]], type);
  }
});

test("find stops title resolution at its record bound even when it has seen one match", async t => {
  const pages = [];
  const client = await session(t, url => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(pathname, "/v1/public/spaces");
    assert.equal(searchParams.get("pageSize"), "100");
    const page = Number(searchParams.get("page"));
    pages.push(page);
    return Response.json({ data: Array.from({ length: 100 }, (_, i) => ({ id: 100 * page + i, title: i === 0 && page === 1 ? "unique so far" : "other" })), hasMore: true });
  });
  const result = await client.callTool({ name: "plaky_find", arguments: { type: "board", query: "test", spaceId: "unique" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /incomplete space title resolution.*1000.*exact ID/i);
  assert.deepEqual(pages, Array.from({ length: 10 }, (_, i) => i + 1));
});

test("listUsers rejects undocumented filters and duplicate emails before I/O", async t => {
  const requests = [];
  const client = await session(t, url => {
    requests.push(new URL(url).searchParams);
    return Response.json({ data: [], hasMore: false });
  });
  for (const args of [{ status: "DISABLED" }, { type: "GUEST" }, { emails: ["a@example.test", "a@example.test"] }]) {
    assert.equal((await client.callTool({ name: "plaky_list_users", arguments: args })).isError, true);
  }
  assert.equal(requests.length, 0);
  const filters = { status: "ACTIVE", type: "ADMIN", emails: ["a@example.test", "b@example.test"] };
  const result = await client.callTool({ name: "plaky_list_users", arguments: filters });
  assert.notEqual(result.isError, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].get("status"), filters.status);
  assert.equal(requests[0].get("type"), filters.type);
  assert.deepEqual(requests[0].getAll("emails"), filters.emails);
});

test("executing a create plan uses the resolved group and exact body without resolver GETs", async t => {
  const requests = [];
  const client = await session(t, (url, init) => {
    const path = new URL(url).pathname;
    requests.push([init.method, path]);
    if (init.method === "POST") {
      assert.deepEqual(JSON.parse(init.body), { title: "New", groupId: 9, fields: { Status: "Done" } });
      return Response.json({ id: 5 }, { status: 201 });
    }
    const records = { spaces: { id: 1, title: "Space" }, boards: { id: 2, title: "Board" }, "item-groups": { id: 9, title: "Group" } };
    return Response.json({ data: [records[path.split("/").at(-1)]], hasMore: false });
  });
  const input = { space: "Space", board: "Board", body: { title: "New", groupTitle: "Group", fields: { Status: "Done" } } };
  const planned = (await workflow(client, plan, "items.create", input)).structuredContent;
  assert.deepEqual(planned.input, { spaceId: "1", boardId: "2", body: { title: "New", groupId: "9", fields: { Status: "Done" } } });
  const requestCount = requests.length;
  const result = await workflow(client, execute, "items.create", planned.input, { dryRun: false });
  assert.equal(result.structuredContent.receipts[0].targetIds.itemId, "5");
  assert.deepEqual(requests.slice(requestCount), [["POST", "/v1/public/spaces/1/boards/2/items"]]);
});

test("a plan cannot silently substitute a redaction for the execution body", async t => {
  const client = await session(t);
  const title = ["pl", "k_", "synthetic"].join("");
  const result = await workflow(client, plan, "items.create", { spaceId: 1, boardId: 2, body: { title } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /exact plan input/);
  assert.equal(JSON.stringify(result).includes(title), false);
  assert.equal(result.structuredContent.input, undefined);
});

test("raw create rejects a fractional ID rounded by JavaScript", async t => {
  const client = await session(t, () => new Response('{"id":12.0000000000000001}', { status: 201 }));
  const result = await client.callTool({ name: "plaky_create_item", arguments: { spaceId: 1, boardId: 2, body: {} } });
  assert.equal(result.isError, true);
  const { receipts, mayHaveCommitted, retryable } = result.structuredContent.error;
  assert.deepEqual([mayHaveCommitted, retryable], [true, false]);
  assert.deepEqual(receipts.map(r => [r.status, r.targetIds.itemId]), [["ambiguous", undefined]]);
});

test("oversized HTTP 400 responses retain a definite rejection receipt", async t => {
  const requestOptions = PlakyClient.prototype.requestOptions;
  t.mock.method(PlakyClient.prototype, "requestOptions", function (options) {
    return requestOptions.call(this, { ...options, maxResponseBytes: 8 });
  });
  const client = await session(t, () => new Response("a longer error body", { status: 400 }));
  const result = await client.callTool({ name: "plaky_delete_item", arguments: item });
  assert.equal(result.isError, true);
  const error = result.structuredContent.error;
  assert.equal(error.name, "PlakyResponseTooLargeError");
  assert.deepEqual([error.attempted, error.mayHaveCommitted, error.retryable], [true, false, false]);
  assert.deepEqual(error.receipts.map(r => [r.status, r.attempted, r.mayHaveCommitted]), [["failed", true, false]]);
});

test("raw comment tools publish nonempty string text and reject invalid bodies before fetch", async t => {
  const fetch = t.mock.fn(() => Response.json({}));
  const client = await session(t, fetch);
  const { tools } = await client.listTools();
  for (const [name, ids] of [["plaky_create_item_comment", item], ["plaky_update_item_comment", { ...item, itemCommentId: 4 }]]) {
    const { body } = tools.find(tool => tool.name === name).inputSchema.properties;
    assert.deepEqual([body.properties.text.type, body.properties.text.minLength], ["string", 1]);
    for (const text of [42, ""]) {
      const result = await client.callTool({ name, arguments: { ...ids, body: { text } } });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /text/);
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("CSV workflow delivers the valid prefix and resumes with the returned schema", async t => {
  const pages = [];
  const client = await session(t, url => {
    const { pathname, searchParams } = new URL(url);
    if (!pathname.endsWith("/items")) return Response.json({ id: pathname.split("/").at(-1) });
    const page = Number(searchParams.get("page"));
    pages.push(page);
    const key = page === 1 ? "seed" : "later";
    return Response.json({ data: [{ id: page, fields: [{ key, value: page }] }], hasMore: page === 1 });
  });
  const args = { spaceId: 1, boardId: 2, format: "csv", maxItems: 10 };
  const first = (await workflow(client, read, "export.items", args)).structuredContent;
  assert.equal(first.returned, 1);
  assert.deepEqual(first.nextCursor, { page: 2, index: 0 });
  assert.deepEqual(first.csvSchema, [{ key: "seed", name: "seed" }]);
  const resume = { ...args, cursor: first.nextCursor, csvSchema: first.csvSchema };
  const stopped = await workflow(client, read, "export.items", resume);
  assert.equal(stopped.isError, true);
  assert.match(stopped.content[0].text, /CSV schema changed at page 2, index 0/);
  const recovered = await workflow(client, read, "export.items", {
    ...resume, csvSchema: [...resume.csvSchema, { key: "later", name: "later" }],
  });
  assert.equal(recovered.structuredContent.complete, true);
  assert.equal(recovered.structuredContent.returned, 1);
  assert.match(recovered.structuredContent.body, /,2,\n$/);
  assert.deepEqual(pages, [1, 2, 2, 2]);
});
