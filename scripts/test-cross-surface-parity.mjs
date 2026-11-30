import { connectMcpServer } from "./lib/mcp-protocol.mjs";
import { defineCsvParity } from "./lib/cross-surface-csv-parity.mjs";
import assert from "node:assert/strict";
import { test, describe, before, after } from "node:test";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));

const ID = {
  spaceId: 1,
  boardId: 2,
  itemId: 3,
  itemCommentId: 4,
  itemFieldKey: "F1",
  itemGroupId: 5,
  itemFileId: 6,
  teamId: 7,
};
const PAGE = 1;
const PAGE_SIZE = 2;
const EXPAND_VALUES = ["space", "board"];
const EXPAND_VALUES_BY_OPERATION = {
  listSpaces: ["board"],
  getSpace: ["board"],
};
const unsafeId = 9007199254740993n;
const wireBodies = {
  moveItemToGroup: { itemGroupId: unsafeId },
  overrideSubscriptions: { userIds: [1, unsafeId], teamIds: [unsafeId, 2] },
  createItem: { title: "Parity", subscribedUserIds: [1, unsafeId], subscribedTeamIds: [unsafeId, 2] },
  updateItemField: { value: "x" },
  updateItemFields: { "string-1": "x" },
  createItemComment: { text: "hi" },
  updateItemComment: { text: "hi2" },
  replaceCommentReactions: { reactions: [{ value: "1f44d" }] },
  createItemGroup: { title: "Parity Group", color: "#123456", ranking: "m" },
  updateItemGroup: { title: "Parity Group Updated", color: "#654321", ranking: "n" },
  updateItemFile: { name: "parity-renamed.txt", description: "Parity file" },
};

const BODIES = JSON.parse(JSON.stringify(wireBodies, (_key, value) => typeof value === "bigint" ? String(value) : value));

const FILTERS = {
  listUsers: { emails: ["ada@example.com", "ben@example.com"], status: "ACTIVE", type: "MEMBER" },
  listItems: { boardViewId: 5, parentId: 9, subitemsBehaviour: "INCLUDE" },
};

const itemIds = { spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId };
const sdkInvokers = {
  moveItemToGroup: (c) => c.items.moveToGroup({ ...itemIds, body: BODIES.moveItemToGroup }),
  getSubscriptions: (c) => c.items.getSubscriptions(itemIds),
  overrideSubscriptions: (c) => c.items.overrideSubscriptions({ ...itemIds, body: BODIES.overrideSubscriptions }),
  listSpaces: (c) => c.spaces.list({ page: PAGE, pageSize: PAGE_SIZE, expand: ["board"] }),
  listTeams: (c) => c.teams.list({ page: PAGE, pageSize: PAGE_SIZE }),
  listUsers: (c) => c.users.list({ page: PAGE, pageSize: PAGE_SIZE, emails: ["ada@example.com", "ben@example.com"], status: "ACTIVE", type: "MEMBER" }),
  listBoards: (c) => c.boards.list({ spaceId: ID.spaceId, page: PAGE, pageSize: PAGE_SIZE }),
  listItems: (c) => c.items.list({ spaceId: ID.spaceId, boardId: ID.boardId, page: PAGE, pageSize: PAGE_SIZE, expand: ["space", "board"], boardViewId: 5, parentId: "9", subitemsBehaviour: "INCLUDE" }),
  createItem: (c) => c.items.create({ spaceId: ID.spaceId, boardId: ID.boardId, body: BODIES.createItem }),
  getSpace: (c) => c.spaces.get({ spaceId: ID.spaceId, expand: ["board"] }),
  getTeam: (c) => c.teams.get(ID.teamId),
  getCurrentUser: (c) => c.users.me(),
  getBoard: (c) => c.boards.get({ spaceId: ID.spaceId, boardId: ID.boardId }),
  listSubitems: (c) => c.items.listSubitems({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, page: PAGE, pageSize: PAGE_SIZE, expand: ["space", "board"] }),
  getItem: (c) => c.items.get({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, expand: ["space", "board"] }),
  deleteItem: (c) => c.items.delete({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId }),
  updateItemField: (c) => c.items.updateField({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemFieldKey: ID.itemFieldKey, body: BODIES.updateItemField }),
  updateItemFields: (c) => c.items.updateFields({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, body: BODIES.updateItemFields }),
  listItemComments: (c) => c.comments.list({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId }),
  createItemComment: (c) => c.comments.create({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, body: BODIES.createItemComment }),
  updateItemComment: (c) => c.comments.update({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemCommentId: ID.itemCommentId, body: BODIES.updateItemComment }),
  deleteItemComment: (c) => c.comments.delete({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemCommentId: ID.itemCommentId }),
  replaceCommentReactions: (c) => c.reactions.replace({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemCommentId: ID.itemCommentId, body: BODIES.replaceCommentReactions }),
  listItemGroups: (c) => c.itemGroups.list({ spaceId: ID.spaceId, boardId: ID.boardId, page: PAGE, pageSize: PAGE_SIZE }),
  createItemGroup: (c) => c.itemGroups.create({ spaceId: ID.spaceId, boardId: ID.boardId, body: BODIES.createItemGroup }),
  getItemGroup: (c) => c.itemGroups.get({ spaceId: ID.spaceId, boardId: ID.boardId, itemGroupId: ID.itemGroupId }),
  updateItemGroup: (c) => c.itemGroups.update({ spaceId: ID.spaceId, boardId: ID.boardId, itemGroupId: ID.itemGroupId, body: BODIES.updateItemGroup }),
  deleteItemGroup: (c) => c.itemGroups.delete({ spaceId: ID.spaceId, boardId: ID.boardId, itemGroupId: ID.itemGroupId }),
  archiveItemGroup: (c) => c.itemGroups.archive({ spaceId: ID.spaceId, boardId: ID.boardId, itemGroupId: ID.itemGroupId }),
  listItemFiles: (c) => c.itemFiles.list({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId }),
  uploadItemFile: (c) => c.itemFiles.upload({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, file: new Blob(["parity"], { type: "text/plain" }), fileName: "parity.txt" }),
  getItemFile: (c) => c.itemFiles.get({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemFileId: ID.itemFileId }),
  updateItemFile: (c) => c.itemFiles.update({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemFileId: ID.itemFileId, body: BODIES.updateItemFile }),
  deleteItemFile: (c) => c.itemFiles.delete({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemFileId: ID.itemFileId }),
  getItemFileDownload: (c) => c.itemFiles.getDownload({ spaceId: ID.spaceId, boardId: ID.boardId, itemId: ID.itemId, itemFileId: ID.itemFileId }),
};

function camelToKebab(value) {
  return value.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function describeOperation(op) {
  const parameters = op.parameters ?? [];
  const pathParameters = parameters.filter((parameter) => parameter.in === "path");
  const queryParameters = uniqueParameters([
    ...parameters.filter((parameter) => parameter.in === "query"),
    ...(op.pagination?.inputs ?? []),
  ]);
  const requestKind = op.request.kind;
  const successKind = op.success.kind;

  const concretePath = op.path.replace(/\{([^}]+)\}/g, (_m, name) => {
    if (!(name in ID)) throw new Error(`no sentinel for path param ${name} in ${op.operationId}`);
    return ID[name];
  });

  const expectedQueryPairs = [];
  const mcpInput = {};
  const cliCmd = camelToKebab(op.operationId);
  const cliFlags = [];
  for (const { name } of pathParameters) {
    mcpInput[name] = ID[name];
    cliFlags.push(`--${camelToKebab(name)}`, String(ID[name]));
  }
  for (const parameter of queryParameters) {
    const value = queryValue(op.operationId, parameter);
    if (value === undefined) continue;
    mcpInput[parameter.name] = value;
    if (Array.isArray(value)) {
      if (parameter.explode === false) {
        const joined = value.join(",");
        expectedQueryPairs.push(`${parameter.name}=${joined}`);
        cliFlags.push(`--${camelToKebab(parameter.name)}`, joined);
      } else {
        for (const entry of value) {
          expectedQueryPairs.push(`${parameter.name}=${entry}`);
          cliFlags.push(`--${camelToKebab(parameter.name)}`, String(entry));
        }
      }
    } else {
      expectedQueryPairs.push(`${parameter.name}=${value}`);
      cliFlags.push(`--${camelToKebab(parameter.name)}`, String(value));
    }
  }
  expectedQueryPairs.sort();

  const expectedBody = wireBodies[op.operationId];
  if (requestKind === "json") {
    assert.ok(expectedBody, `No JSON fixture for ${op.operationId}`);
    mcpInput.body = BODIES[op.operationId];
    cliFlags.push("--body", JSON.stringify(expectedBody, (_key, value) =>
      typeof value === "bigint" ? JSON.rawJSON(String(value)) : value));
  } else if (requestKind === "multipart") {
    mcpInput.fileBase64 = Buffer.from("parity").toString("base64");
    mcpInput.fileName = "parity.txt";
    mcpInput.contentType = "text/plain";
    cliFlags.push("--file", "__PARITY_UPLOAD__", "--filename", "parity.txt", "--content-type", "text/plain");
  }
  if (op.confirmation === "destructive") cliFlags.push("--confirm");

  return {
    operationId: op.operationId,
    mcpName: op.mcpName,
    method: op.method,
    concretePath,
    expectedQueryPairs,
    requestKind,
    successKind,
    successStatus: op.success.status,
    createdIdPointer: op.success.createdIdPointer,
    sensitiveLink: op.success.sensitiveLink === true,
    expectedBody,
    mcpInput,
    cliCmd,
    cliFlags,
  };
}

function uniqueParameters(parameters) {
  const seen = new Set();
  return parameters.filter(({ name }) => {
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

function queryValue(operationId, parameter) {
  if (parameter.name === "page") return PAGE;
  if (parameter.name === "pageSize") return PAGE_SIZE;
  if (parameter.name === "expand") return EXPAND_VALUES_BY_OPERATION[operationId] ?? EXPAND_VALUES;
  const filtered = FILTERS[operationId]?.[parameter.name];
  if (filtered !== undefined) return filtered;
  if (parameter.schema.default !== undefined) return parameter.schema.default;
  if (Array.isArray(parameter.schema.enum) && parameter.schema.enum.length > 0) return parameter.schema.enum[0];
  switch (parameter.schema.type) {
    case "string": return "fixture";
    case "integer":
    case "number": return 1;
    case "boolean": return true;
    case "array": return [parameter.schema.items?.enum?.[0] ?? "fixture"];
    default: return undefined;
  }
}

// An integer written in digits is kept exact as a bigint. One written with a
// fraction or an exponent (1e21) stays the double JSON.parse read; the rows
// that send one compare the text.
function parseWireBody(raw) {
  return JSON.parse(raw, (_key, value, context) =>
    typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value) && /^-?\d+$/.test(context.source) ? BigInt(context.source) : value);
}

function dissect(captured) {
  const url = new URL(captured.url, "http://parity.local");
  const queryPairs = [...url.searchParams.entries()].map(([k, v]) => `${k}=${v}`).sort();
  return { method: captured.method, pathname: url.pathname, queryPairs, body: captured.body, bodyKind: captured.bodyKind };
}

function recordingFetch(store) {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const method = (init && init.method) || (typeof input === "object" && input.method) || "GET";
    const rawBody = init && init.body;
    const { body, bodyKind } = await normalizeFetchBody(rawBody);
    store.push({ url, method, body, bodyKind, text: typeof rawBody === "string" ? rawBody : undefined });
    return responseStub(method, url);
  };
}

async function normalizeFetchBody(rawBody) {
  if (rawBody === undefined || rawBody === null || rawBody === "") return { body: undefined, bodyKind: "none" };
  if (rawBody instanceof FormData) {
    return {
      body: await normalizeMultipart(rawBody),
      bodyKind: "multipart",
    };
  }
  try {
    return { body: parseWireBody(typeof rawBody === "string" ? rawBody : String(rawBody)), bodyKind: "json" };
  } catch {
    return { body: rawBody, bodyKind: "other" };
  }
}

async function normalizeMultipart(formData) {
  const entries = [...formData.entries()];
  assert.equal(entries.length, 1, `multipart request must contain exactly one part, received ${entries.length}`);
  assert.notEqual(typeof entries[0][1], "string", "multipart file part must be binary");
  // The platform's own serialization: the bytes fetch sends for this FormData,
  // read the way the CLI's bytes are read.
  const serialized = new Response(formData);
  return normalizeMultipartBytes(Buffer.from(await serialized.arrayBuffer()), serialized.headers.get("content-type"));
}

function normalizeMultipartBytes(rawBytes, contentType) {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  assert.ok(boundaryMatch, "multipart content type must include a boundary");
  const boundary = (boundaryMatch[1] ?? boundaryMatch[2]).trim();
  const opening = Buffer.from(`--${boundary}\r\n`);
  assert.equal(rawBytes.subarray(0, opening.length).equals(opening), true, "multipart body must start with its boundary");

  const headerEnd = rawBytes.indexOf(Buffer.from("\r\n\r\n"), opening.length);
  assert.notEqual(headerEnd, -1, "multipart part must terminate its headers");
  const headerText = rawBytes.subarray(opening.length, headerEnd).toString("utf8");
  const disposition = /^content-disposition:\s*form-data;([^\r\n]+)$/im.exec(headerText);
  assert.ok(disposition, "multipart part must include a form-data content disposition");
  const partNameMatch = /(?:^|;)\s*name=(?:"([^"]+)"|([^;\s]+))/i.exec(disposition[1]);
  const fileNameMatch = /(?:^|;)\s*filename=(?:"([^"]+)"|([^;\s]+))/i.exec(disposition[1]);
  const partName = partNameMatch?.[1] ?? partNameMatch?.[2];
  const fileName = fileNameMatch?.[1] ?? fileNameMatch?.[2];
  assert.ok(partName, "multipart part must include a name");
  assert.ok(fileName, "multipart file part must include a filename");
  const partContentType = /^content-type:\s*([^\r\n]+)$/im.exec(headerText)?.[1].trim() ?? "";

  const contentStart = headerEnd + 4;
  const contentEnd = rawBytes.indexOf(Buffer.from(`\r\n--${boundary}`), contentStart);
  assert.notEqual(contentEnd, -1, "multipart part must end at its boundary");
  const bytes = rawBytes.subarray(contentStart, contentEnd);
  return {
    partName,
    fileName,
    // The header line as sent: a name can be spelled several ways that parse alike.
    disposition: `form-data;${disposition[1]}`,
    contentType: partContentType,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function responseStub(method, url) {
  const pathname = new URL(url, "http://parity.local").pathname;
  const operation = operations.find((candidate) => candidate.method === method && candidate.concretePath === pathname);
  if (!operation) throw new Error(`no parity metadata for ${method} ${pathname}`);
  const status = operation.successStatus;
  if (operation.successKind === "void") return new Response(null, { status });
  const body = JSON.stringify(responseBody(operation));
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

function responseBody(operation) {
  if (operation.operationId === "getSubscriptions") return { users: [], teams: [] };
  if (operation.successKind === "json-array") return [];
  if (operation.successKind === "paged-object") return { data: [], hasMore: false };
  if (operation.sensitiveLink) return { url: "https://download.example.test/parity", expiresInSeconds: 60 };
  if (operation.createdIdPointer === "$.id") return { id: 1 };
  return {};
}

function ensureBuild(prefix) {
  execFileSync("npm", ["--prefix", prefix, "run", "build"], { cwd: root, stdio: "inherit" });
}

const metadata = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8"));
const operations = metadata.operations.map(describeOperation);

let sdkModule;
let sdkClient;
let mcpServer;
let mcpClient;
let savedFetch;
const sdkStore = [];
const mcpStore = [];
const cliStore = [];
let tmpDir;
let binPath;
let recorder;
let cliBase;
let uploadPath;

before(async () => {
  ensureBuild("sdk");
  ensureBuild("mcp-server");

  const sdkMod = sdkModule = await import(pathToFileURL(join(root, "sdk/esm/index.js")).href);
  sdkClient = new sdkMod.PlakyClient({
    apiKey: "test-api-key",
    serverURL: "http://127.0.0.1",
    maxRetries: 0,
    fetch: recordingFetch(sdkStore),
  });

  savedFetch = globalThis.fetch;
  globalThis.fetch = recordingFetch(mcpStore);
  const mcpMod = await import(pathToFileURL(join(root, "mcp-server/esm/server/index.js")).href);
  const { server } = mcpMod.buildServer({
    apiKey: "test-api-key",
    serverURL: "http://127.0.0.1",
    mode: "all",
    scopes: ["read", "write", "destructive"],
  });
  ({ client: mcpClient, handle: mcpServer } = await connectMcpServer(server, "plaky115-parity"));
});

let cliRecorderReady;

// Both CLI suites share one binary and one loopback recorder.
function startCliRecorder() {
  cliRecorderReady ??= buildCliAndRecorder();
  return cliRecorderReady;
}

async function buildCliAndRecorder() {
  tmpDir = mkdtempSync(join(tmpdir(), "plaky115-parity-"));
  uploadPath = join(tmpDir, "parity.txt");
  writeFileSync(uploadPath, "parity");
  binPath = join(tmpDir, "plaky115-parity");
  execFileSync("go", ["build", "-o", binPath, "./cmd/plaky115"], { cwd: join(root, "cli"), stdio: "inherit" });

  recorder = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const rawBytes = Buffer.concat(chunks);
        const raw = rawBytes.toString("utf8");
        const contentType = req.headers["content-type"] ?? "";
        let body;
        let bodyKind = "none";
        if (contentType.startsWith("multipart/form-data")) {
          bodyKind = "multipart";
          body = normalizeMultipartBytes(rawBytes, contentType);
        } else if (raw) {
          try {
            body = parseWireBody(raw);
            bodyKind = "json";
          } catch {
            body = raw;
            bodyKind = "other";
          }
        }
        cliStore.push({ method: req.method, url: req.url, body, bodyKind, text: bodyKind === "json" ? raw : undefined });
        const operation = operations.find((candidate) => candidate.method === req.method && candidate.concretePath === new URL(req.url, "http://parity.local").pathname);
        if (!operation) throw new Error(`no parity metadata for ${req.method} ${req.url}`);
        res.statusCode = operation.successStatus;
        if (operation.successKind === "void") {
          res.end();
        } else {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(responseBody(operation)));
        }
      } catch {
        res.statusCode = 500;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end("parity recorder failure");
      }
    });
  });
  await new Promise((resolve, reject) => {
    recorder.once("error", reject);
    recorder.listen(0, "127.0.0.1", resolve);
  });
  cliBase = `http://127.0.0.1:${recorder.address().port}`;
}

after(async () => {
  if (savedFetch) globalThis.fetch = savedFetch;
  if (mcpClient) await mcpClient.close();
  if (mcpServer) await mcpServer.close();
  if (recorder?.listening) await new Promise((resolve) => recorder.close(resolve));
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

async function captureSdk(op) {
  const before = sdkStore.length;
  await sdkInvokers[op.operationId](sdkClient);
  assert.equal(sdkStore.length, before + 1, `SDK ${op.operationId} should make exactly one request`);
  return dissect(sdkStore[sdkStore.length - 1]);
}

async function captureMcp(op) {
  const before = mcpStore.length;
  const response = await mcpClient.callTool({ name: op.mcpName, arguments: op.mcpInput });
  assert.notEqual(response.isError, true, `MCP ${op.mcpName} returned an error: ${JSON.stringify(response.structuredContent ?? response.content)}`);
  if (op.method !== "GET") {
    assert.ok(response.structuredContent.receipts.some(receipt => receipt.operation === op.operationId && receipt.status === "completed"));
  }
  assert.equal(mcpStore.length, before + 1, `MCP ${op.mcpName} should make exactly one request`);
  return dissect(mcpStore[mcpStore.length - 1]);
}

async function captureCli(op) {
  const before = cliStore.length;
  const flags = op.cliFlags.map((value) => value === "__PARITY_UPLOAD__" ? uploadPath : value);
  const args = ["--api-key", "ci-stub", "--server-url", cliBase, "raw", op.cliCmd, ...flags];
  await execFileAsync(binPath, args, { env: { ...process.env, PLAKY115_API_KEY: "", PLAKY115_API_KEY_AUTH: "" } });
  assert.equal(cliStore.length, before + 1, `CLI ${op.cliCmd} should make exactly one request`);
  return dissect(cliStore[cliStore.length - 1]);
}

test("tools/list advertises required body properties and raw mutation receipts", async () => {
  const { tools } = await mcpClient.listTools();
  for (const op of metadata.operations) {
    const tool = tools.find(entry => entry.name === op.mcpName);
    if (op.mutation) assert.ok(tool.outputSchema.required.includes("receipts"), op.operationId);
    for (const name of op.request.requiredProperties ?? []) {
      if (op.request.kind !== "json") continue;
      const body = tool.inputSchema.properties.body;
      assert.ok(Object.hasOwn(body.properties, name) && body.required.includes(name), `${op.operationId}.${name}`);
    }
  }
});

test("raw field path validation precedes dispatch and response guards preserve exact expiry", async t => {
  const calls = [];
  let payload;
  t.mock.method(globalThis, "fetch", async () => {
    calls.push(true);
    return Response.json(payload);
  });
  const scope = { spaceId: 1, boardId: 2, itemId: 3 };
  for (const key of ["", ".", ".."]) {
    const result = await mcpClient.callTool({
      name: "plaky_update_item_field", arguments: { ...scope, itemFieldKey: key, body: { value: null } },
    });
    assert.equal(result.isError, true);
  }
  assert.deepEqual(calls, []);
  payload = { users: 42 };
  assert.equal((await mcpClient.callTool({ name: "plaky_get_subscriptions", arguments: scope })).isError, true);
  for (const expiry of [undefined, 60, "9223372036854775807", -1, "01", "9223372036854775808"]) {
    payload = { url: "https://example.invalid", expiresInSeconds: expiry };
    const result = await mcpClient.callTool({ name: "plaky_get_item_file_download", arguments: { ...scope, itemFileId: 4 } });
    if ([undefined, 60, "9223372036854775807"].includes(expiry)) {
      assert.notEqual(result.isError, true);
      assert.equal(result.structuredContent.expiresInSeconds, expiry);
    } else {
      assert.equal(result.isError, true);
    }
  }
});

test("metadata operation set is unique and drives the parity matrix", () => {
  assert.equal(new Set(operations.map(({ operationId }) => operationId)).size, operations.length);
  assert.equal(operations.length, 35);
  assert.deepEqual(Object.keys(sdkInvokers).sort(), operations.map(({ operationId }) => operationId).sort());
});

// Values outside the documented query schema: expand entries that are not in
// the operation's item enum, and a page size above the documented int32 format.
const UNDOCUMENTED_QUERY_VALUES = [
  ["listItems", "expand", ["subitems"]],
  ["getItem", "expand", ["group", "subitems"]],
  ["getItem", "expand", ["group,subitems"]],
  ["getSpace", "expand", ["items"]],
  ["listItems", "pageSize", 2147483648],
  ["listUsers", "pageSize", 2147483648],
];

async function rejectsBeforeDispatch(surface, op, name, value) {
  const store = surface === "MCP" ? mcpStore : cliStore;
  const before = store.length;
  const pathParameters = (metadata.operations.find(({ operationId }) => operationId === op.operationId).parameters ?? [])
    .filter((parameter) => parameter.in === "path").map((parameter) => parameter.name);
  if (surface === "MCP") {
    const input = Object.fromEntries(pathParameters.map((parameter) => [parameter, ID[parameter]]));
    const response = await mcpClient.callTool({ name: op.mcpName, arguments: { ...input, [name]: value } });
    assert.equal(response.isError, true, `MCP ${op.mcpName} accepted ${name}=${value}`);
  } else {
    const flags = pathParameters.flatMap((parameter) => [`--${camelToKebab(parameter)}`, String(ID[parameter])]);
    for (const entry of [value].flat()) flags.push(`--${camelToKebab(name)}`, String(entry));
    await assert.rejects(
      execFileAsync(binPath, ["--api-key", "ci-stub", "--server-url", cliBase, "raw", op.cliCmd, ...flags],
        { env: { ...process.env, PLAKY115_API_KEY: "", PLAKY115_API_KEY_AUTH: "" } }),
      `CLI ${op.cliCmd} accepted ${name}=${value}`,
    );
  }
  assert.equal(store.length, before, `${surface} ${op.operationId} dispatched ${name}=${value}`);
}

// One input, two generated surfaces. A probe gives the raw MCP arguments and the
// raw CLI flags for the same request. "accept" requires one identical upstream
// request from each surface, and "reject" requires none from either and CLI
// exit status 1. Every row states its decision.
const UPLOAD = "__PARITY_UPLOAD__";
const uploadBytes = Buffer.from("parity").toString("base64");

function uploadName(fileName, expect) {
  return {
    name: `uploadItemFile file name ${JSON.stringify(fileName)}`, operationId: "uploadItemFile", expect,
    mcp: { fileBase64: uploadBytes, fileName }, cli: ["--file", UPLOAD, "--filename", fileName],
  };
}

// The part header both surfaces send for an accepted file name: raw UTF-8 in a
// quoted filename, with a double quote percent-encoded, as fetch writes it.
function uploadHeader(fileName, written = fileName) {
  return { ...uploadName(fileName, "accept"), disposition: `form-data; name="file"; filename="${written}"` };
}

// The media type both surfaces send for the part, a refusal by both, or the two they send.
function uploadType(given, sent) {
  return {
    name: `uploadItemFile media type ${JSON.stringify(given)}`, operationId: "uploadItemFile",
    expect: sent === undefined ? "reject" : typeof sent === "string" ? "accept" : differs("capital letters in a media type parameter"),
    ...(sent === undefined ? {} : { contentType: typeof sent === "string" ? { mcp: sent, cli: sent } : sent }),
    mcp: { fileBase64: uploadBytes, fileName: "note.txt", contentType: given }, cli: ["--file", UPLOAD, "--filename", "note.txt", "--content-type", given],
  };
}

// The CLI receives the JSON text and MCP receives what a JSON client would
// decode from it. options.mcpBody replaces that decoding where a JavaScript
// number cannot hold the value, options.wire states the upstream body, and
// options.wireText states its exact JSON text, as each surface that accepts
// sends it. options.asFile gives the CLI the text as `--body @file`, for a
// body too large for a command line.
function jsonBody(operationId, name, json, expect, options = {}) {
  return {
    name: `${operationId} ${name}`, operationId, expect, wire: options.wire, wireText: options.wireText, text: json,
    mcp: { body: options.mcpBody ?? JSON.parse(json) }, cli: ["--body", options.asFile ? { file: json } : json],
  };
}

// Every way a row may state that raw CLI and raw MCP differ. All but the last
// come from one fact: the CLI reads the JSON text the caller wrote, and a raw
// MCP tool receives the value its client's JSON parser built from that text.
// A row names its class with differs(); every other row requires the same
// decision and the same upstream request from both. `decisions` is what each
// surface does, `holds` is what a row of the class must be, `mcpSays` is the
// refusal raw MCP must give for it, and `readme` is the phrase cli/README.md
// uses for it. The test below pins the rows of each class, so a new
// difference needs a class, a reason and a row here first.
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_JSON_DEPTH = 128;
// What refuseInexactJson in mcp-server/src/runtime/exact-json.ts refuses, read
// from the value JSON.parse builds: an integer-valued number outside the safe
// range, in either sign and any spelling, and an own __proto__ key.
const anywhere = (value, test) => test(value) || value !== null && typeof value === "object" && Object.values(value).some((member) => anywhere(member, test));
const holdsInexactInteger = (value) => anywhere(value, (member) => typeof member === "number" && Number.isInteger(member) && !Number.isSafeInteger(member));
const holdsOwnProto = (value) => anywhere(value, (member) => member !== null && typeof member === "object" && Object.hasOwn(member, "__proto__"));
const jsonDepth = (value) => value !== null && typeof value === "object" ? 1 + Math.max(0, ...Object.values(value).map(jsonDepth)) : 0;
// The exact values of the numbers in a JSON text, in order. JSON.parse would compare the nearest doubles, which
// are equal for texts that state different numbers.
const exactNumbers = (text) => (text.match(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [])
  .filter((token) => token[0] !== '"').map((token) => {
    const [, sign, whole, fraction = "", exponent = "0"] = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
    const digits = (whole + fraction).replace(/^0+/, "");
    const significant = digits.replace(/0+$/, "");
    // A zero has one value, whatever its sign and exponent.
    return significant === "" ? "0" : `${sign}${significant}e${BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length)}`;
  });
const sameExactNumbers = (left, right) => JSON.stringify(exactNumbers(left)) === JSON.stringify(exactNumbers(right));
const STATED_DIFFERENCES = Object.freeze({
  "integer beyond 2^53 - 1": {
    reason: "MCP receives the number already rounded to a double and refuses it anywhere in a body; the CLI reads the digits and sends them as written, or as the exact integer where it is an ID",
    decisions: { mcp: "reject", cli: "accept" },
    holds: (probe) => holdsInexactInteger(JSON.parse(probe.text)) && (probe.wire !== undefined || probe.wireText === probe.text),
    mcpSays: /this integer cannot be carried exactly through JSON in this server/,
    readme: "an integer beyond 2^53 - 1 written as a JSON number",
  },
  "own __proto__ key": {
    reason: "MCP refuses an object with an own __proto__ key, because copying the object would drop the key; the CLI reads the text and sends the key as written",
    decisions: { mcp: "reject", cli: "accept" },
    holds: (probe) => holdsOwnProto(JSON.parse(probe.text)) && !holdsInexactInteger(JSON.parse(probe.text)) && probe.wireText === probe.text,
    mcpSays: /the property name \\*"__proto__\\*" cannot be sent/,
    readme: "an object key `__proto__`",
  },
  "repeated object key": {
    reason: "the CLI refuses a body that states one key twice; MCP receives the object its client's parser built, which kept the last value",
    decisions: { mcp: "accept", cli: "reject" },
    holds: (probe) => JSON.stringify(JSON.parse(probe.text)).length < probe.text.length && probe.wire !== undefined,
    readme: "a repeated object key",
  },
  "nesting above 128 levels": {
    reason: "the CLI bounds the depth of the JSON text it reads at 128 containers; MCP receives a built value and states no depth limit",
    decisions: { mcp: "accept", cli: "reject" },
    holds: (probe) => jsonDepth(JSON.parse(probe.text)) > MAX_JSON_DEPTH,
    readme: "nesting deeper than 128 levels",
  },
  "body above 16 MiB": {
    reason: "the CLI bounds the JSON text it reads at 16 MiB; MCP receives a built value and states no size limit of its own",
    decisions: { mcp: "accept", cli: "reject" },
    holds: (probe) => Buffer.byteLength(probe.text) > MAX_JSON_BYTES,
    readme: "a body larger than 16 MiB",
  },
  "number spelling": {
    reason: "both send the same number: the CLI with the digits the caller wrote, MCP as JavaScript writes the double its client parsed",
    decisions: { mcp: "accept", cli: "accept" },
    // The two texts differ, and differ only in how a number is spelled.
    holds: (probe) => probe.wireText.cli === probe.text && probe.wireText.mcp === JSON.stringify(JSON.parse(probe.text))
      && probe.wireText.mcp !== probe.wireText.cli && sameExactNumbers(probe.wireText.mcp, probe.wireText.cli),
    readme: "a number outside an ID that JavaScript would spell another way",
  },
  "digits a double drops": {
    reason: "MCP receives the nearest double, cannot see that digits were dropped, and sends the double; the CLI sends the digits the caller wrote",
    decisions: { mcp: "accept", cli: "accept" },
    holds: (probe) => probe.wireText.cli === probe.text && probe.wireText.mcp === JSON.stringify(JSON.parse(probe.text))
      && !sameExactNumbers(probe.wireText.mcp, probe.wireText.cli),
    readme: "a number outside an ID with digits a double drops",
  },
  "string escape": {
    reason: "both send the same string: Go's JSON encoder writes <, >, &, U+2028 and U+2029 as \\u escapes, JSON.stringify writes the characters",
    decisions: { mcp: "accept", cli: "accept" },
    holds: (probe) => probe.wireText.mcp === JSON.stringify(JSON.parse(probe.text)) && probe.wireText.cli !== probe.wireText.mcp
      && /\\u(?:003c|003e|0026|2028|2029)/.test(probe.wireText.cli) && JSON.stringify(JSON.parse(probe.wireText.cli)) === probe.wireText.mcp,
    readme: "a string that holds `<`, `>`, `&`, U+2028 or U+2029",
  },
  // This one applies to every body, so the engine compares the two texts with
  // the keys of each object sorted; its rows state both texts as they are sent.
  "object key order": {
    reason: "both send the same object: the CLI writes its keys sorted, MCP in the order its client's object holds them, integer-like keys first",
    decisions: { mcp: "accept", cli: "accept" },
    holds: (probe) => probe.wireText.mcp === JSON.stringify(JSON.parse(probe.text)) && probe.wireText.cli !== probe.wireText.mcp
      && sortKeys(probe.wireText.cli) === sortKeys(probe.wireText.mcp),
    readme: "an object whose keys are not in sorted order",
  },
  "capital letters in a media type parameter": {
    reason: "both send the same media type, but a JavaScript Blob, which carries the file for MCP, lower-cases all of it; the CLI writes the part header itself and keeps the letters of a parameter value",
    decisions: { mcp: "accept", cli: "accept" },
    holds: (probe) => probe.contentType.mcp !== probe.contentType.cli && probe.contentType.mcp === probe.contentType.cli.toLowerCase(),
    readme: "capital letters in the value of a media type parameter",
  },
  // The one class that is not about reading text: a flag value from an unset
  // shell variable is an empty entry, so the CLI refuses it on every list flag.
  "empty entry in a list of strings": {
    reason: "the CLI refuses an empty entry of any repeated flag; the raw MCP schema for a list of plain strings admits an empty string and sends it",
    decisions: { mcp: "accept", cli: "reject" },
    holds: (probe) => Object.values(probe.mcp).some((value) => Array.isArray(value) && value.length === 1 && value[0] === "") && probe.query !== undefined,
    readme: "an empty entry in a list of plain strings",
  },
});
const differs = (name) => {
  assert.ok(STATED_DIFFERENCES[name], `undeclared difference class ${name}`);
  return Object.freeze({ differs: name });
};
// The classes whose rows are sent by both surfaces with a different JSON text.
const TEXT_CLASSES = ["number spelling", "digits a double drops", "string escape", "object key order"];

// JSON text with the members of every object sorted by key and nothing else
// changed: each string and number keeps the characters it was written with.
// Text with whitespace between tokens is refused; neither surface writes any.
function sortKeys(text) {
  let at = 0;
  const scalar = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  const expect = (character) => {
    if (text[at] !== character) throw new Error(`JSON text is not compact at offset ${at}`);
    at++;
  };
  const string = () => {
    const start = at;
    expect('"');
    while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
    at++;
    return text.slice(start, at);
  };
  const list = (close, member) => {
    at++;
    const members = [];
    while (text[at] !== close) {
      if (members.length) expect(",");
      members.push(member());
    }
    at++;
    return members;
  };
  const value = () => {
    if (text[at] === '"') return string();
    if (text[at] === "[") return `[${list("]", value).join(",")}]`;
    if (text[at] === "{") {
      const members = list("}", () => {
        const key = string();
        expect(":");
        return [key, value()];
      });
      const order = (key) => JSON.parse(key);
      members.sort(([a], [b]) => order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
      return `{${members.map(([key, member]) => `${key}:${member}`).join(",")}}`;
    }
    scalar.lastIndex = at;
    const token = scalar.exec(text);
    if (!token) throw new Error(`JSON text is not compact at offset ${at}`);
    at += token[0].length;
    return token[0];
  };
  const sorted = value();
  if (at !== text.length) throw new Error(`JSON text is not compact at offset ${at}`);
  return sorted;
}
const EXACT_ONLY_IN_CLI = differs("integer beyond 2^53 - 1");
// A JSON integer raw MCP cannot have read exactly, outside an ID: the CLI sends the text as written.
const inexact = (operationId, name, text) => jsonBody(operationId, name, text, EXACT_ONLY_IN_CLI, { wireText: text });
// A body with an own __proto__ key, which the CLI sends as written.
const proto = (operationId, name, text) => jsonBody(operationId, name, text, differs("own __proto__ key"), { wireText: text });
// A number in a position that is not an ID: the value of one field.
const spelled = (literal, difference = "number spelling") => {
  const text = `{"value":${literal}}`;
  return jsonBody("updateItemField", `value ${literal} as a JSON number`, text, differs(difference),
    { wireText: { mcp: JSON.stringify(JSON.parse(text)), cli: text } });
};
const nested = (levels) => `{"value":${"[".repeat(levels - 1)}${"]".repeat(levels - 1)}}`;
// A body of exactly `bytes` bytes.
const sized = (bytes) => `{"value":"${"a".repeat(bytes - '{"value":""}'.length)}"}`;

const groupBody = (title, color = "#123456") => JSON.stringify({ title, color });
const groupTitle = (name, title, expect) => jsonBody("createItemGroup", `title ${name}`, groupBody(title), expect);
const moveTo = (name, literal, expect, options) =>
  jsonBody("moveItemToGroup", `itemGroupId ${name}`, `{"itemGroupId":${literal}}`, expect, options);
const fieldValue = (name, json, expect, options) => jsonBody("updateItemField", name, json, expect, options);
const subscriptions = (name, json, expect, options) => jsonBody("overrideSubscriptions", name, json, expect, options);
const subscribers = (name, literal, expect, options) =>
  subscriptions(`userIds ${name}`, `{"userIds":${literal},"teamIds":[]}`, expect, options);
const subscribed = (...userIds) => ({ userIds, teamIds: [] });
// An accepted name is sent as written, so the row states it as the upstream body.
const renamed = (name, expect, label = name.length > 8 ? `of ${name.length} characters` : JSON.stringify(name)) =>
  jsonBody("updateItemFile", `name ${label}`, JSON.stringify({ name }), expect, expect === "accept" ? { wire: { name } } : {});
const astral = "\u{1F600}";
const int64Max = 9223372036854775807n;

// Zod measures a string in Unicode code points: a surrogate pair counts once.
// Go's len counts bytes and JavaScript's length counts UTF-16 units, so each
// boundary below is stated in all three.
const BODY_PROBES = [
  groupTitle("empty", "", "reject"),
  groupTitle("of 255 ASCII characters", "a".repeat(255), "accept"),
  groupTitle("of 256 ASCII characters", "a".repeat(256), "reject"),
  groupTitle("of 255 two-byte characters (510 bytes)", "é".repeat(255), "accept"),
  groupTitle("of 256 two-byte characters", "é".repeat(256), "reject"),
  groupTitle("of 255 astral characters (510 units, 1020 bytes)", astral.repeat(255), "accept"),
  groupTitle("of 256 astral characters", astral.repeat(256), "reject"),
  groupTitle("of 127 astral and 2 ASCII characters (256 units, 129 code points)", `${astral.repeat(127)}ab`, "accept"),
  groupTitle("of 254 astral and 2 ASCII characters (256 code points)", `${astral.repeat(254)}ab`, "reject"),
  groupTitle("of 127 combining pairs and 1 ASCII character (255 code points)", `${"é".repeat(127)}a`, "accept"),
  groupTitle("of 128 combining pairs (256 code points)", "é".repeat(128), "reject"),
  jsonBody("createItemGroup", "title as a number", '{"title":5,"color":"#123456"}', "reject"),
  jsonBody("createItemGroup", "title null", '{"title":null,"color":"#123456"}', "reject"),
  jsonBody("createItemGroup", "title missing", '{"color":"#123456"}', "reject"),
  jsonBody("createItemGroup", "color empty", '{"title":"x","color":""}', "accept"),
  jsonBody("createItemGroup", "color null", '{"title":"x","color":null}', "reject"),
  jsonBody("createItemGroup", "color as a number", '{"title":"x","color":5}', "reject"),
  jsonBody("createItemGroup", "body as an array", "[]", "reject"),
  jsonBody("createItemGroup", "body as a string", '"x"', "reject"),
  jsonBody("createItemGroup", "body null", "null", "reject"),
  jsonBody("updateItemGroup", "ranking empty", '{"title":"x","color":"#123456","ranking":""}', "reject"),
  jsonBody("updateItemGroup", "ranking as a number", '{"title":"x","color":"#123456","ranking":5}', "reject"),
  jsonBody("updateItemGroup", "title of 256 characters", JSON.stringify({ title: "a".repeat(256), color: "#123456", ranking: "m" }), "reject"),
  jsonBody("updateItemFile", "name empty", '{"name":""}', "reject"),
  jsonBody("updateItemFile", "name of 256 characters", JSON.stringify({ name: "a".repeat(256) }), "reject"),
  // 255 characters, but 1020 UTF-8 bytes: over the file-name limit.
  jsonBody("updateItemFile", "name of 255 astral characters", JSON.stringify({ name: astral.repeat(255) }), "reject"),
  jsonBody("updateItemFile", "name as a number", '{"name":5}', "reject"),
  jsonBody("updateItemFile", "name null", '{"name":null}', "reject"),
  jsonBody("updateItemFile", "name missing", "{}", "reject"),
  jsonBody("createItemComment", "text empty", '{"text":""}', "reject"),
  jsonBody("createItemComment", "text as a number", '{"text":5}', "reject"),
  jsonBody("updateItemComment", "text empty", '{"text":""}', "reject"),
  jsonBody("replaceCommentReactions", "reactions null", '{"reactions":null}', "accept"),
  jsonBody("replaceCommentReactions", "reactions missing", "{}", "reject"),

  // Body IDs. Both surfaces take a JSON integer or a canonical digit string and
  // send a JSON number.
  moveTo('"abc"', '"abc"', "reject"),
  moveTo('"5"', '"5"', "accept", { wire: { itemGroupId: 5 } }),
  moveTo("5", "5", "accept", { wire: { itemGroupId: 5 } }),
  moveTo("0", "0", "accept", { wire: { itemGroupId: 0 } }),
  moveTo("the int64 maximum as a string", `"${int64Max}"`, "accept", { wire: { itemGroupId: int64Max } }),
  moveTo("one above the int64 maximum as a string", `"${int64Max + 1n}"`, "reject"),
  moveTo('"01"', '"01"', "reject"),
  moveTo('""', '""', "reject"),
  moveTo('"-1"', '"-1"', "reject"),
  moveTo('"+1"', '"+1"', "reject"),
  moveTo('"1.0"', '"1.0"', "reject"),
  moveTo('" 5"', '" 5"', "reject"),
  moveTo("-1", "-1", "reject"),
  moveTo("1.5", "1.5", "reject"),
  moveTo("null", "null", "reject"),
  moveTo("true", "true", "reject"),
  moveTo("[5]", "[5]", "reject"),
  moveTo('{"id":5}', '{"id":5}', "reject"),
  jsonBody("moveItemToGroup", "itemGroupId missing", "{}", "reject"),
  // JSON.parse reads these spellings as the integers 1, 1000 and 0.
  moveTo("1.0", "1.0", "accept", { wire: { itemGroupId: 1 } }),
  moveTo("1e3", "1e3", "accept", { wire: { itemGroupId: 1000 } }),
  moveTo("-0", "-0", "accept", { wire: { itemGroupId: 0 } }),
  moveTo("-0.0", "-0.0", "accept", { wire: { itemGroupId: 0 } }),
  moveTo("1e400", "1e400", "reject", { mcpBody: { itemGroupId: Infinity } }),
  moveTo("the largest safe integer", "9007199254740991", "accept", { wire: { itemGroupId: 9007199254740991 } }),
  moveTo("9007199254740993.0", "9007199254740993.0", "reject"),
  moveTo("one above the int64 maximum", `${int64Max + 1n}`, "reject"),
  moveTo("1e21", "1e21", "reject"),
  moveTo("-9007199254740993", "-9007199254740993", "reject"),
  moveTo("1e18", "1e18", "reject"),
  // A JavaScript number cannot hold an integer above 2^53 - 1, so MCP takes
  // such an ID as a digit string. The CLI reads the JSON text itself and sends
  // the integer literal byte for byte.
  moveTo("9007199254740993 as each surface states it", "9007199254740993", "accept",
    { mcpBody: { itemGroupId: "9007199254740993" }, wire: { itemGroupId: 9007199254740993n } }),
  moveTo("the int64 maximum as each surface states it", `${int64Max}`, "accept",
    { mcpBody: { itemGroupId: `${int64Max}` }, wire: { itemGroupId: int64Max } }),
  // The one deliberate difference: the same JSON number text.
  moveTo("2^53 as a JSON number", "9007199254740992", EXACT_ONLY_IN_CLI, { wire: { itemGroupId: 9007199254740992n } }),
  moveTo("9007199254740993 as a JSON number", "9007199254740993", EXACT_ONLY_IN_CLI, { wire: { itemGroupId: 9007199254740993n } }),

  jsonBody("createItem", 'groupId "abc"', '{"title":"x","groupId":"abc"}', "reject"),
  jsonBody("createItem", 'groupId "5"', '{"title":"x","groupId":"5"}', "accept", { wire: { title: "x", groupId: 5 } }),
  jsonBody("createItem", "groupId null", '{"title":"x","groupId":null}', "reject"),
  jsonBody("createItem", "groupId 1.5", '{"title":"x","groupId":1.5}', "reject"),
  jsonBody("createItem", "groupId true", '{"title":"x","groupId":true}', "reject"),
  jsonBody("createItem", "parentId the int64 maximum as a string", `{"title":"x","parentId":"${int64Max}"}`, "accept", { wire: { title: "x", parentId: int64Max } }),
  jsonBody("createItem", "parentId -1", '{"title":"x","parentId":-1}', "reject"),
  jsonBody("createItem", "empty object", "{}", "accept", { wire: {} }),
  jsonBody("createItemComment", 'repliesToId "abc"', '{"text":"x","repliesToId":"abc"}', "reject"),
  jsonBody("createItemComment", 'repliesToId "7"', '{"text":"x","repliesToId":"7"}', "accept", { wire: { text: "x", repliesToId: 7 } }),
  jsonBody("createItemComment", "repliesToId null", '{"text":"x","repliesToId":null}', "reject"),
  jsonBody("updateItemComment", 'repliesToId "abc"', '{"text":"x","repliesToId":"abc"}', "reject"),

  // {} clears a field, so the value must be stated. Any JSON value is one.
  fieldValue("without value", "{}", "reject"),
  fieldValue("with another property only", '{"other":1}', "reject"),
  fieldValue("value null", '{"value":null}', "accept", { wire: { value: null } }),
  fieldValue("value empty string", '{"value":""}', "accept", { wire: { value: "" } }),
  fieldValue("value 0", '{"value":0}', "accept", { wire: { value: 0 } }),
  fieldValue("value false", '{"value":false}', "accept", { wire: { value: false } }),
  fieldValue("value a digit string above 2^53", '{"value":"9007199254740993"}', "accept", { wire: { value: "9007199254740993" } }),

  // An omitted array removes those subscribers, so both must be stated.
  subscriptions("without either array", "{}", "reject"),
  subscriptions("without teamIds", '{"userIds":[]}', "reject"),
  subscriptions("without userIds", '{"teamIds":[]}', "reject"),
  subscriptions("two empty arrays", '{"userIds":[],"teamIds":[]}', "accept", { wire: { userIds: [], teamIds: [] } }),
  subscriptions("teamIds null", '{"userIds":[],"teamIds":null}', "reject"),
  // Arrays of body IDs (request.idArrayProperties). The property must be an
  // array, each element follows the body ID rule above, a digit string is sent
  // as a JSON number, and duplicates are sent as written, in order.
  subscribers("[5]", "[5]", "accept", { wire: subscribed(5) }),
  subscribers("[]", "[]", "accept", { wire: subscribed() }),
  subscribers("[0]", "[0]", "accept", { wire: subscribed(0) }),
  subscribers("[5,5]", "[5,5]", "accept", { wire: subscribed(5, 5) }),
  subscribers("[7,5,6]", "[7,5,6]", "accept", { wire: subscribed(7, 5, 6) }),
  subscribers("the largest safe integer", "[9007199254740991]", "accept", { wire: subscribed(9007199254740991) }),
  subscribers("9007199254740993 as each surface states it", "[9007199254740993]", "accept",
    { mcpBody: { userIds: ["9007199254740993"], teamIds: [] }, wire: subscribed(9007199254740993n) }),
  // The same deliberate difference as for one body ID.
  subscribers("2^53 as a JSON number", "[9007199254740992]", EXACT_ONLY_IN_CLI, { wire: subscribed(9007199254740992n) }),
  subscribers("9007199254740993 as a JSON number", "[9007199254740993]", EXACT_ONLY_IN_CLI, { wire: subscribed(9007199254740993n) }),
  subscribers("a safe ID beside 9007199254740993 as a JSON number", "[5,9007199254740993]", EXACT_ONLY_IN_CLI, { wire: subscribed(5, 9007199254740993n) }),
  subscribers('["5"]', '["5"]', "accept", { wire: subscribed(5) }),
  subscribers('[5,"5"]', '[5,"5"]', "accept", { wire: subscribed(5, 5) }),
  subscribers("the int64 maximum as a string", `["${int64Max}"]`, "accept", { wire: subscribed(int64Max) }),
  jsonBody("overrideSubscriptions", 'teamIds ["7"]', '{"userIds":[5],"teamIds":["7"]}', "accept", { wire: { userIds: [5], teamIds: [7] } }),
  jsonBody("createItem", 'subscribedUserIds ["5"]', '{"title":"x","subscribedUserIds":["5"]}', "accept",
    { wire: { title: "x", subscribedUserIds: [5] } }),
  jsonBody("createItem", "subscribedTeamIds the int64 maximum as a string", `{"title":"x","subscribedTeamIds":["${int64Max}"]}`, "accept",
    { wire: { title: "x", subscribedTeamIds: [int64Max] } }),
  jsonBody("createItem", "both subscriber arrays empty", '{"title":"x","subscribedUserIds":[],"subscribedTeamIds":[]}', "accept",
    { wire: { title: "x", subscribedUserIds: [], subscribedTeamIds: [] } }),
  jsonBody("createItem", "no subscriber array", '{"title":"x"}', "accept", { wire: { title: "x" } }),
  // JSON.parse reads these spellings as the integers 1, 1000 and 0.
  subscribers("[1.0]", "[1.0]", "accept", { wire: subscribed(1) }),
  subscribers("[1e3]", "[1e3]", "accept", { wire: subscribed(1000) }),
  subscribers("[-0]", "[-0]", "accept", { wire: subscribed(0) }),
  subscribers("[1e400]", "[1e400]", "reject", { mcpBody: { userIds: [Infinity], teamIds: [] } }),
  subscribers("[9007199254740993.0]", "[9007199254740993.0]", "reject"),
  subscribers("one above the int64 maximum as a string", `["${int64Max + 1n}"]`, "reject"),
  subscribers("one above the int64 maximum", `[${int64Max + 1n}]`, "reject"),
  subscribers('["abc"]', '["abc"]', "reject"),
  subscribers('["01"]', '["01"]', "reject"),
  subscribers('[""]', '[""]', "reject"),
  subscribers('["-1"]', '["-1"]', "reject"),
  subscribers('["+1"]', '["+1"]', "reject"),
  subscribers('[" 5"]', '[" 5"]', "reject"),
  subscribers("[-1]", "[-1]", "reject"),
  subscribers("[1.5]", "[1.5]", "reject"),
  subscribers("[null]", "[null]", "reject"),
  subscribers("[true]", "[true]", "reject"),
  subscribers("[[5]]", "[[5]]", "reject"),
  subscribers('[{"id":5}]', '[{"id":5}]', "reject"),
  subscribers('[5,"abc"]', '[5,"abc"]', "reject"),
  subscribers("null", "null", "reject"),
  subscribers('"5"', '"5"', "reject"),
  subscribers("5", "5", "reject"),
  subscribers("true", "true", "reject"),
  subscribers('{"0":5}', '{"0":5}', "reject"),
  jsonBody("overrideSubscriptions", 'teamIds ["abc"]', '{"userIds":[],"teamIds":["abc"]}', "reject"),
  jsonBody("createItem", 'subscribedUserIds ["abc"]', '{"title":"x","subscribedUserIds":["abc"]}', "reject"),
  jsonBody("createItem", "subscribedUserIds null", '{"title":"x","subscribedUserIds":null}', "reject"),
  jsonBody("createItem", "subscribedTeamIds [1.5]", '{"title":"x","subscribedTeamIds":[1.5]}', "reject"),
  jsonBody("createItem", "subscribedTeamIds 5", '{"title":"x","subscribedTeamIds":5}', "reject"),
];

// JSON escapes written out, so that this file states them without holding one.
const escapes = (...units) => units.map((unit) => "\\" + "u" + unit).join("");
const lineSeparators = String.fromCodePoint(0x2028, 0x2029);

// What reading the JSON text decides in the CLI, beside what MCP does with the
// value its client parsed from the same text.
const TEXT_PROBES = [
  // A number no double holds: JSON.parse gives MCP Infinity, and both refuse.
  fieldValue("1e400", '{"value":1e400}', "reject", { mcpBody: { value: Infinity } }),
  fieldValue("1e999", '{"value":1e999}', "reject", { mcpBody: { value: Infinity } }),
  fieldValue("-1e400", '{"value":-1e400}', "reject", { mcpBody: { value: -Infinity } }),
  fieldValue("1e400 inside an array", '{"value":[1,1e400]}', "reject", { mcpBody: { value: [1, Infinity] } }),
  fieldValue("1e400 inside an object", '{"value":{"amount":1e400}}', "reject", { mcpBody: { value: { amount: Infinity } } }),
  jsonBody("updateItemFields", "a field set to 1e400", '{"number-1":1e400}', "reject", { mcpBody: { "number-1": Infinity } }),
  jsonBody("updateItemFields", "a field set to 1e999 beside a valid one", '{"string-1":"x","number-1":1e999}', "reject",
    { mcpBody: { "string-1": "x", "number-1": Infinity } }),
  // An integer beyond 2^53 - 1 outside an ID. Raw MCP refuses it wherever it
  // stands in the body, in either sign and any spelling, and the CLI sends the
  // digits as written.
  inexact("updateItemField", "value 9007199254740993", '{"value":9007199254740993}'),
  inexact("updateItemField", "value 2^53", '{"value":9007199254740992}'),
  inexact("updateItemField", "value the int64 maximum", `{"value":${int64Max}}`),
  inexact("updateItemField", "value -9007199254740993", '{"value":-9007199254740993}'),
  inexact("updateItemField", "value 1e21", '{"value":1e21}'),
  inexact("updateItemField", "value 9007199254740993.0", '{"value":9007199254740993.0}'),
  inexact("updateItemField", "value 9007199254740993 inside an array", '{"value":[1,9007199254740993]}'),
  inexact("updateItemField", "value 9007199254740993 inside an object", '{"value":{"amount":9007199254740993}}'),
  inexact("updateItemFields", "a field set to 9007199254740993", '{"number-1":9007199254740993}'),
  inexact("updateItemFields", "a field holding 1e21 three levels down", '{"number-1":{"a":[{"b":1e21}]}}'),
  inexact("createItem", "a property holding 9007199254740993 beside the title", '{"fields":{"number-1":9007199254740993},"title":"x"}'),
  // The largest safe integers are the same text from both.
  fieldValue("value 2^53 - 1", '{"value":9007199254740991}', "accept", { wireText: '{"value":9007199254740991}' }),
  fieldValue("value -(2^53 - 1)", '{"value":-9007199254740991}', "accept", { wireText: '{"value":-9007199254740991}' }),
  jsonBody("createItem", "a property holding 2^53 - 1 beside the title", '{"fields":{"number-1":9007199254740991},"title":"x"}', "accept",
    { wireText: '{"fields":{"number-1":9007199254740991},"title":"x"}' }),
  // An own __proto__ key, wherever an object stands. Raw MCP refuses it and
  // the CLI sends it as written.
  proto("updateItemFields", "a field named __proto__", '{"__proto__":"x"}'),
  proto("updateItemFields", "a field named __proto__ beside a valid one", '{"__proto__":{"b":1},"string-1":"a"}'),
  proto("updateItemField", "__proto__ beside value", '{"__proto__":2,"value":1}'),
  proto("updateItemField", "__proto__ inside the value", '{"value":{"__proto__":1}}'),
  proto("updateItemField", "__proto__ inside an array element of the value", '{"value":[{"__proto__":null}]}'),
  proto("createItem", "__proto__ beside the title", '{"__proto__":{},"title":"x"}'),
  // The name as a value, a longer key, and the other prototype names are ordinary text to both.
  fieldValue("the string __proto__ as the value", '{"value":"__proto__"}', "accept", { wireText: '{"value":"__proto__"}' }),
  fieldValue("keys named __proto__x, constructor and prototype", '{"value":{"__proto__x":1,"constructor":2,"prototype":3}}', "accept",
    { wireText: '{"value":{"__proto__x":1,"constructor":2,"prototype":3}}' }),
  // A number JavaScript spells the way it was written is the same text from both.
  fieldValue("1.5 as a JSON number", '{"value":1.5}', "accept", { wireText: '{"value":1.5}' }),
  fieldValue("100 as a JSON number", '{"value":100}', "accept", { wireText: '{"value":100}' }),
  fieldValue("1e-7 as a JSON number", '{"value":1e-7}', "accept", { wireText: '{"value":1e-7}' }),
  // What a JSON encoder may write in more than one way: five characters are
  // written as escapes by the CLI alone, and every other one the same by both.
  fieldValue("a string with <, >, & and the line separators", JSON.stringify({ value: `<b>&</b> ${lineSeparators}` }), differs("string escape"), {
    wireText: {
      mcp: `{"value":"<b>&</b> ${lineSeparators}"}`,
      cli: `{"value":"${escapes("003c")}b${escapes("003e", "0026", "003c")}/b${escapes("003e")} ${escapes("2028", "2029")}"}`,
    },
  }),
  fieldValue("a string with a quote, a backslash, a tab, U+007F and U+00A0", JSON.stringify({ value: `"\\\t${String.fromCodePoint(0x7f, 0xa0)}` }), "accept",
    { wireText: `{"value":"\\"\\\\\\t${String.fromCodePoint(0x7f, 0xa0)}"}` }),
  // Whitespace between tokens is written by neither, and the CLI sorts keys.
  fieldValue("keys out of order, written with whitespace", '{ "value" : { "b" : 1 , "a" : [ 2 , 3 ] , "": null } }', differs("object key order"),
    { wireText: { mcp: '{"value":{"b":1,"a":[2,3],"":null}}', cli: '{"value":{"":null,"a":[2,3],"b":1}}' } }),
  jsonBody("updateItemFields", "fields out of order", '{"string-2":"b","string-1":"a","10":"c","2":"d"}', differs("object key order"),
    { wireText: { mcp: '{"2":"d","10":"c","string-2":"b","string-1":"a"}', cli: '{"10":"c","2":"d","string-1":"a","string-2":"b"}' } }),
  fieldValue("keys already in sorted order", '{"value":{"a":1,"b":{"c":2,"d":3}}}', "accept", { wireText: '{"value":{"a":1,"b":{"c":2,"d":3}}}' }),
  spelled("1.0"),
  spelled("1E2"),
  spelled("100.00"),
  spelled("-0"),
  spelled("1.50"),
  spelled("[1.0,2.50]"),
  spelled("0.12345678901234567890123", "digits a double drops"),
  spelled("1.0000000000000000001", "digits a double drops"),
  spelled("1e-400", "digits a double drops"),
  spelled("4.9406564584124654e-324", "digits a double drops"),
  spelled("[1,0.30000000000000000000001]", "digits a double drops"),
  fieldValue("numbers a double states as written", '{"value":[0.1,5e-324,1.5e-7,9007199254740991]}', "accept",
    { wireText: '{"value":[0.1,5e-324,1.5e-7,9007199254740991]}' }),
  jsonBody("updateItemFields", "one field stated twice", '{"string-1":"a","string-1":"b"}', differs("repeated object key"),
    { wire: { "string-1": "b" } }),
  fieldValue("a key stated twice inside the value", '{"value":{"a":1,"a":2}}', differs("repeated object key"), { wire: { value: { a: 2 } } }),
  fieldValue("nested 128 levels", nested(MAX_JSON_DEPTH), "accept"),
  fieldValue("nested 129 levels", nested(MAX_JSON_DEPTH + 1), differs("nesting above 128 levels")),
  fieldValue("a body of exactly 16 MiB", sized(MAX_JSON_BYTES), "accept", { asFile: true }),
  fieldValue("a body of 16 MiB and one byte", sized(MAX_JSON_BYTES + 1), differs("body above 16 MiB"), { asFile: true }),
];

// A list given one empty entry. options.query states the query an accepting surface sends.
const emptyEntry = (operationId, name, expect, options = {}) => ({
  name: `${operationId} ${name} with one empty entry`, operationId, expect, query: options.query,
  mcp: { [name]: [""] }, cli: [`--${camelToKebab(name)}`, ""],
});

// A flag is text and a JSON argument is typed. A canonical value reaches MCP as
// the number or digit string a client would send; any other spelling reaches it
// as the same text, which no integer schema accepts.
function queryFlag(operationId, name, text, mcpValue, expect) {
  return {
    name: `${operationId} ${name}=${JSON.stringify(text)}`, operationId, expect,
    mcp: { [name]: mcpValue }, cli: [`--${camelToKebab(name)}`, text],
  };
}

const NON_CANONICAL_INTEGERS = ["0x10", "0b1", "0o7", "1_0", "010", "+1", "-0", "1.0", "1e1", " 1", ""];

// Text that is not well-formed Unicode is refused by both surfaces before any
// request. The CLI receives the escape as JSON text; MCP receives the string a
// JSON client decodes from it, which holds the unpaired surrogate itself. Text
// that is well formed is sent with the same JSON text by both.
const loneHigh = escapes("d800");
const loneLow = escapes("dc00");
const replacementCharacter = String.fromCodePoint(0xfffd);
const commented = (name, text, expect, wireText) =>
  jsonBody("createItemComment", `text ${name}`, `{"text":"${text}"}`, expect, wireText === undefined ? {} : { wireText });
const UNICODE_PROBES = [
  fieldValue("value with an unpaired high surrogate", `{"value":"a${loneHigh}b"}`, "reject"),
  fieldValue("value with an unpaired low surrogate", `{"value":"a${loneLow}b"}`, "reject"),
  fieldValue("value array element with an unpaired surrogate", `{"value":["ok","${loneHigh}"]}`, "reject"),
  fieldValue("value object property name with an unpaired surrogate", `{"value":{"k${loneHigh}":1}}`, "reject"),
  jsonBody("updateItemFields", "field key with an unpaired surrogate", `{"string-1":"x","k${loneLow}":"y"}`, "reject"),
  jsonBody("updateItemFields", "field value with an unpaired surrogate", `{"string-1":"a${loneHigh}"}`, "reject"),
  jsonBody("updateItemFile", "name with an unpaired surrogate", `{"name":"a${loneHigh}b.txt"}`, "reject"),
  jsonBody("createItemGroup", "title with an unpaired surrogate", `{"title":"a${loneHigh}b","color":"#123456"}`, "reject"),
  jsonBody("updateItemGroup", "title with an unpaired surrogate", `{"title":"a${loneLow}b","color":"#123456","ranking":"m"}`, "reject"),
  jsonBody("createItem", "title with an unpaired surrogate", `{"title":"a${loneHigh}b"}`, "reject"),
  jsonBody("updateItemComment", "text with an unpaired surrogate", `{"text":"a${loneHigh}b"}`, "reject"),
  jsonBody("replaceCommentReactions", "reaction value with an unpaired surrogate", `{"reactions":[{"value":"${escapes("d83d")}"}]}`, "reject"),
  commented("with an unpaired high surrogate", `a${loneHigh}b`, "reject"),
  commented("ending in an unpaired high surrogate", `a${loneHigh}`, "reject"),
  commented("with a low surrogate before a high one", escapes("dc00", "d800"), "reject"),
  commented("with two high surrogates", escapes("d83d", "d83d"), "reject"),
  commented("with a pair and then an unpaired high surrogate", escapes("d83d", "de00", "d83d"), "reject"),
  commented("with a correctly paired escape", escapes("d83d", "de00"), "accept", `{"text":"${astral}"}`),
  commented("with a correctly paired escape in upper case", escapes("D83D", "DE00"), "accept", `{"text":"${astral}"}`),
  commented("with a literal astral character", astral, "accept", `{"text":"${astral}"}`),
  commented("with U+FFFD written literally", replacementCharacter, "accept", `{"text":"${replacementCharacter}"}`),
  commented("with U+FFFD written as an escape", escapes("fffd"), "accept", `{"text":"${replacementCharacter}"}`),
  commented("with an escaped backslash before text that looks like an escape", "\\\\ud800", "accept", '{"text":"\\\\ud800"}'),
  jsonBody("updateItemFields", "field key with a correctly paired escape", `{"k${escapes("d83d", "de00")}":"v"}`, "accept",
    { wireText: `{"k${astral}":"v"}` }),
];

const DECISION_PROBES = [
  ...["parentId", "boardViewId", "page", "pageSize"].flatMap((name) =>
    NON_CANONICAL_INTEGERS.map((text) => queryFlag("listItems", name, text, text, "reject"))),
  queryFlag("listUsers", "page", "0x10", "0x10", "reject"),
  queryFlag("listItems", "parentId", "16", 16, "accept"),
  queryFlag("listItems", "parentId", "16", "16", "accept"),
  queryFlag("listItems", "parentId", "0", 0, "accept"),
  queryFlag("listItems", "parentId", "9007199254740993", "9007199254740993", "accept"),
  queryFlag("listItems", "parentId", "9223372036854775807", "9223372036854775807", "accept"),
  queryFlag("listItems", "parentId", "9223372036854775808", "9223372036854775808", "reject"),
  queryFlag("listItems", "parentId", "-1", -1, "reject"),
  queryFlag("listItems", "page", "7", 7, "accept"),
  queryFlag("listItems", "page", "0", 0, "reject"),
  queryFlag("listItems", "page", "-1", -1, "reject"),
  queryFlag("listItems", "pageSize", "2147483647", 2147483647, "accept"),
  queryFlag("listItems", "pageSize", "2147483648", 2147483648, "reject"),
  uploadName(".", "reject"),
  uploadName("..", "reject"),
  uploadName("...", "accept"),
  uploadName(".hidden", "accept"),
  uploadHeader("report.pdf"),
  uploadHeader("résumé.pdf"),
  uploadHeader("日本語.txt"),
  uploadHeader(`${astral} notes.txt`),
  uploadHeader('we"ird.txt', "we%22ird.txt"),
  uploadHeader("a b;c=d.txt"),
  uploadHeader("100%25.txt"),
  uploadHeader("utf-8''name.txt"),
  uploadType("text/plain", "text/plain"),
  uploadType("TEXT/PLAIN ; Charset=utf-8", "text/plain;charset=utf-8"),
  uploadType('text/plain; name="Report.PDF"', { mcp: 'text/plain;name="report.pdf"', cli: 'text/plain;name="Report.PDF"' }),
  uploadType("text/plain; charset=UTF-8", { mcp: "text/plain;charset=utf-8", cli: "text/plain;charset=UTF-8" }),
  uploadType('text/plain; b="x;y"; a=1; a=2', 'text/plain;b="x;y";a=1;a=2'),
  uploadType("text/plain; title*0=a; title*1=b", "text/plain;title*0=a;title*1=b"),
  uploadType('text/plain; q="a\\"b"', 'text/plain;q="a\\"b"'),
  uploadType(" text/plain ", "text/plain"),
  uploadType("text/plain;"),
  uploadType("text/plain; charset"),
  uploadType("text/plain; a=b c"),
  uploadType('text/plain; a="b'),
  uploadType("text /plain"),
  uploadType("text/plain/x"),
  uploadType("text"),
  uploadType(" "),
  uploadType('text/plain; name="café"'),
  // An empty file name or media type is not the default of either surface.
  uploadName("", "reject"),
  {
    name: "uploadItemFile media type empty", operationId: "uploadItemFile", expect: "reject",
    mcp: { fileBase64: uploadBytes, fileName: "note.txt", contentType: "" }, cli: ["--file", UPLOAD, "--filename", "note.txt", "--content-type", ""],
  },
  // A renamed file follows the upload file-name rule (request.fileNameProperties):
  // no dot segment, slash, backslash or control character, and at most 255
  // UTF-8 bytes.
  renamed("...", "accept"),
  renamed(".hidden", "accept"),
  renamed("é".repeat(127), "accept"),
  renamed("résumé 日本語 \u{1F600}.txt", "accept", "with accented, CJK and astral characters"),
  renamed(`${"é".repeat(127)}a`, "accept", "of 255 UTF-8 bytes in 128 characters"),
  renamed("é".repeat(128), "reject", "of 256 UTF-8 bytes in 128 characters"),
  renamed("a".repeat(255), "accept", "of 255 ASCII characters"),
  renamed(".", "reject"),
  renamed("..", "reject"),
  renamed("a/b", "reject"),
  renamed("/", "reject"),
  renamed("a\\b", "reject"),
  renamed("a\u0001b", "reject"),
  renamed("a\nb", "reject"),
  renamed("a\u007fb", "reject", "with U+007F"),
  renamed("a\u009fb", "reject", "with U+009F"),
  renamed(`a${String.fromCodePoint(0xa0)}b`, "accept", "with a no-break space"),
  emptyEntry("listUsers", "emails", differs("empty entry in a list of strings"), { query: ["emails="] }),
  emptyEntry("listItems", "expand", "reject"),
  ...UNICODE_PROBES,
  ...BODY_PROBES,
  ...TEXT_PROBES,
];

// Nothing else may be stated as a difference: a row either expects one decision
// and one upstream request from both surfaces, or names a declared class and is
// listed here. cli/README.md names the same classes and no other.
test("every stated difference between raw CLI and raw MCP belongs to a declared class", () => {
  const rows = Object.fromEntries(Object.keys(STATED_DIFFERENCES).map((name) => [name, []]));
  for (const probe of DECISION_PROBES) {
    if (typeof probe.expect === "string") {
      assert.ok(["accept", "reject"].includes(probe.expect), probe.name);
      assert.notEqual(typeof probe.wireText, "object", `${probe.name} states two texts without a class`);
      continue;
    }
    const stated = STATED_DIFFERENCES[probe.expect.differs];
    assert.ok(stated, `${probe.name} names no declared class`);
    assert.equal(typeof probe.wireText === "object", TEXT_CLASSES.includes(probe.expect.differs), `${probe.name} states two texts exactly when its class is a text class`);
    assert.ok(stated.holds(probe), `${probe.name} is not a case of "${probe.expect.differs}"`);
    rows[probe.expect.differs].push(probe.name);
  }
  assert.deepEqual(rows, {
    "integer beyond 2^53 - 1": [
      "moveItemToGroup itemGroupId 2^53 as a JSON number",
      "moveItemToGroup itemGroupId 9007199254740993 as a JSON number",
      "overrideSubscriptions userIds 2^53 as a JSON number",
      "overrideSubscriptions userIds 9007199254740993 as a JSON number",
      "overrideSubscriptions userIds a safe ID beside 9007199254740993 as a JSON number",
      "updateItemField value 9007199254740993",
      "updateItemField value 2^53",
      "updateItemField value the int64 maximum",
      "updateItemField value -9007199254740993",
      "updateItemField value 1e21",
      "updateItemField value 9007199254740993.0",
      "updateItemField value 9007199254740993 inside an array",
      "updateItemField value 9007199254740993 inside an object",
      "updateItemFields a field set to 9007199254740993",
      "updateItemFields a field holding 1e21 three levels down",
      "createItem a property holding 9007199254740993 beside the title",
    ],
    "own __proto__ key": [
      "updateItemFields a field named __proto__",
      "updateItemFields a field named __proto__ beside a valid one",
      "updateItemField __proto__ beside value",
      "updateItemField __proto__ inside the value",
      "updateItemField __proto__ inside an array element of the value",
      "createItem __proto__ beside the title",
    ],
    "repeated object key": [
      "updateItemFields one field stated twice",
      "updateItemField a key stated twice inside the value",
    ],
    "nesting above 128 levels": ["updateItemField nested 129 levels"],
    "body above 16 MiB": ["updateItemField a body of 16 MiB and one byte"],
    "number spelling": [
      "updateItemField value 1.0 as a JSON number",
      "updateItemField value 1E2 as a JSON number",
      "updateItemField value 100.00 as a JSON number",
      "updateItemField value -0 as a JSON number",
      "updateItemField value 1.50 as a JSON number",
      "updateItemField value [1.0,2.50] as a JSON number",
    ],
    "digits a double drops": [
      "updateItemField value 0.12345678901234567890123 as a JSON number",
      "updateItemField value 1.0000000000000000001 as a JSON number",
      "updateItemField value 1e-400 as a JSON number",
      "updateItemField value 4.9406564584124654e-324 as a JSON number",
      "updateItemField value [1,0.30000000000000000000001] as a JSON number",
    ],
    "string escape": ["updateItemField a string with <, >, & and the line separators"],
    "object key order": [
      "updateItemField keys out of order, written with whitespace",
      "updateItemFields fields out of order",
    ],
    "capital letters in a media type parameter": [
      'uploadItemFile media type "text/plain; name=\\"Report.PDF\\""',
      'uploadItemFile media type "text/plain; charset=UTF-8"',
    ],
    "empty entry in a list of strings": ["listUsers emails with one empty entry"],
  });

  // A class either changes a decision or changes the text sent, and says why.
  const readme = readFileSync(join(root, "cli/README.md"), "utf8").replace(/\s+/g, " ");
  for (const [name, stated] of Object.entries(STATED_DIFFERENCES)) {
    assert.ok(stated.reason.length > 0 && typeof stated.holds === "function", name);
    assert.ok(["accept", "reject"].includes(stated.decisions.mcp) && ["accept", "reject"].includes(stated.decisions.cli), name);
    assert.ok(readme.includes(stated.readme), `cli/README.md does not state "${stated.readme}"`);
  }
  const listed = readme.match(/states every case in which the two differ: (.*?)\. In every other row/);
  assert.ok(listed, "cli/README.md lists the stated differences");
  assert.equal(listed[1].split("; ").length, Object.keys(STATED_DIFFERENCES).length, "cli/README.md lists one case per class");
});

function pathParameterNames(operationId) {
  return (metadata.operations.find((candidate) => candidate.operationId === operationId).parameters ?? [])
    .filter((parameter) => parameter.in === "path").map((parameter) => parameter.name);
}

async function decideMcp(op, input) {
  const before = mcpStore.length;
  const path = Object.fromEntries(pathParameterNames(op.operationId).map((name) => [name, ID[name]]));
  const response = await mcpClient.callTool({ name: op.mcpName, arguments: { ...path, ...input } });
  return {
    decision: response.isError === true ? "reject" : "accept", requests: mcpStore.slice(before).map(dissect), texts: mcpStore.slice(before).map((request) => request.text),
    said: JSON.stringify(response.structuredContent ?? response.content),
  };
}

async function decideCli(op, flags) {
  const before = cliStore.length;
  const path = pathParameterNames(op.operationId).flatMap((name) => [`--${camelToKebab(name)}`, String(ID[name])]);
  const bodyPath = join(tmpDir, "body.json");
  const args = ["--api-key", "ci-stub", "--server-url", cliBase, "raw", op.cliCmd, ...path, ...flags.map((value) => {
    if (value === UPLOAD) return uploadPath;
    if (typeof value === "string") return value;
    writeFileSync(bodyPath, value.file);
    return `@${bodyPath}`;
  })];
  // Without the confirmation every destructive command is refused, whatever its body.
  const { confirmation } = metadata.operations.find((candidate) => candidate.operationId === op.operationId);
  if (confirmation === "destructive") args.push("--confirm");
  let exitCode = 0;
  try {
    await execFileAsync(binPath, args, { env: { ...process.env, PLAKY115_API_KEY: "", PLAKY115_API_KEY_AUTH: "" } });
  } catch (error) {
    exitCode = error.code;
  }
  return { decision: exitCode === 0 ? "accept" : "reject", exitCode, requests: cliStore.slice(before).map(dissect), texts: cliStore.slice(before).map((request) => request.text) };
}

describe("raw CLI and raw MCP reach the same decision", () => {
  before(startCliRecorder);
  for (const probe of DECISION_PROBES) {
    test(probe.name, async () => {
      const op = operations.find((candidate) => candidate.operationId === probe.operationId);
      const mcp = await decideMcp(op, probe.mcp);
      const cli = await decideCli(op, probe.cli);
      const expected = typeof probe.expect === "string" ? { mcp: probe.expect, cli: probe.expect } : STATED_DIFFERENCES[probe.expect.differs].decisions;
      assert.deepEqual({ mcp: mcp.decision, cli: cli.decision }, expected);
      // A class that names its refusal is refused for that reason and no other.
      const { mcpSays } = STATED_DIFFERENCES[probe.expect.differs] ?? {};
      if (mcpSays) assert.match(mcp.said, mcpSays);
      // Rows of the two classes of numbers parse to the same doubles, but for the sign of a zero. The exact
      // values are compared by the class.
      const sameNumbers = ["number spelling", "digits a double drops"].includes(probe.expect.differs);
      const sent = (request) => sameNumbers ? { ...request, body: JSON.parse(JSON.stringify(request.body)) }
        : probe.contentType ? { ...request, body: { ...request.body, contentType: undefined } } : request;
      for (const [surface, result] of [["MCP", mcp], ["CLI", cli]]) {
        assert.equal(result.requests.length, result.decision === "accept" ? 1 : 0,
          `${surface} ${result.decision} with ${result.requests.length} upstream requests`);
      }
      if (cli.decision === "reject") assert.equal(cli.exitCode, 1, "a CLI validation failure exits 1");
      if (cli.decision === "accept" && mcp.decision === "accept") {
        assert.deepEqual(sent(cli.requests[0]), sent(mcp.requests[0]));
        // Parsed JSON hides spelling, escapes and whitespace, so the text of a
        // JSON body is compared too, with the keys of each object sorted (the
        // "object key order" class), on every row but those of a class that
        // states a text for each surface.
        if (cli.texts[0] !== undefined || mcp.texts[0] !== undefined) {
          if (TEXT_CLASSES.includes(probe.expect.differs)) assert.equal(typeof probe.wireText, "object", "a row of a text class states both texts");
          else assert.equal(sortKeys(cli.texts[0]), sortKeys(mcp.texts[0]), "the two surfaces send different JSON text for the same value");
        }
      }
      if (probe.wire !== undefined) {
        for (const result of [mcp, cli]) {
          if (result.decision === "accept") assert.deepEqual(result.requests[0].body, probe.wire);
        }
      }
      if (probe.query !== undefined) {
        for (const result of [mcp, cli]) {
          if (result.decision === "accept") assert.deepEqual(result.requests[0].queryPairs, probe.query);
        }
      }
      if (probe.contentType !== undefined) {
        assert.deepEqual({ mcp: mcp.requests[0].body.contentType, cli: cli.requests[0].body.contentType }, probe.contentType);
      }
      if (probe.disposition !== undefined) {
        assert.deepEqual({ mcp: mcp.requests[0].body.disposition, cli: cli.requests[0].body.disposition },
          { mcp: probe.disposition, cli: probe.disposition });
      }
      // Parsed JSON hides how a character was spelled, so these rows compare the text sent.
      // One text means every surface that accepts sends it; a row of a text class states one per surface.
      if (probe.wireText !== undefined) {
        const one = (result) => result.decision === "accept" ? probe.wireText : undefined;
        assert.deepEqual({ mcp: mcp.texts[0], cli: cli.texts[0] },
          typeof probe.wireText === "string" ? { mcp: one(mcp), cli: one(cli) } : probe.wireText);
      }
    });
  }
});

defineCsvParity({ start: startCliRecorder, sdk: () => sdkModule, fetch: () => savedFetch, bin: () => binPath });

for (const [surface, capture] of [["SDK", captureSdk], ["MCP", captureMcp], ["CLI", captureCli]]) {
  describe(`${surface} wire parity`, () => {
    if (surface === "CLI") before(startCliRecorder);
    if (surface !== "SDK") {
      test("raw query values outside the documented schema fail before dispatch", async () => {
        for (const [operationId, name, value] of UNDOCUMENTED_QUERY_VALUES) {
          await rejectsBeforeDispatch(surface, operations.find((op) => op.operationId === operationId), name, value);
        }
      });
    }
    for (const op of operations) {
      test(op.operationId, async () => {
        const request = await capture(op);
        assert.equal(request.method, op.method);
        assert.equal(request.pathname, op.concretePath);
        assert.deepEqual(request.queryPairs, op.expectedQueryPairs);
        assert.equal(request.bodyKind, op.requestKind);
        if (op.requestKind === "multipart") {
          assert.deepEqual(request.body, {
            partName: "file", fileName: "parity.txt", disposition: 'form-data; name="file"; filename="parity.txt"', contentType: "text/plain", size: 6,
            sha256: createHash("sha256").update("parity").digest("hex"),
          });
        } else {
          assert.deepEqual(request.body, op.expectedBody);
        }
      });
    }
  });
}
