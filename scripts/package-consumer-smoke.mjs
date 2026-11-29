#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { importMcpModule } from "./lib/mcp-protocol.mjs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyDigestManifest } from "./lib/release-artifacts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "plaky115-consumer-"));

try {
  const tarDir = join(tmp, "tarballs");
  const consumer = join(tmp, "consumer");
  mkdirSync(tarDir, { recursive: true });
  mkdirSync(consumer, { recursive: true });

  const artifactManifestPath = readOption("--artifacts-manifest");
  const artifacts = artifactManifestPath
    ? await verifyDigestManifest(artifactManifestPath)
    : undefined;
  const sdkTar = artifacts ? join(artifacts.manifestRoot, artifacts.records.find((record) => record.package === "plaky115").relativePath) : pack("sdk", tarDir);
  const mcpTar = artifacts ? join(artifacts.manifestRoot, artifacts.records.find((record) => record.package === "plaky115-mcp").relativePath) : pack("mcp-server", tarDir);

  writeFileSync(join(consumer, "package.json"), `${JSON.stringify({ type: "module", private: true }, null, 2)}\n`);
  run("npm", ["install", "--silent", "--prefer-offline", "--no-audit", "--no-fund", sdkTar, mcpTar], {
    cwd: consumer,
  });

  run("node", [
    "--input-type=module",
    "-e",
    [
      "import { PlakyClient, ItemFilesResource, ItemGroupsResource, FolderId, ItemFileId, ItemGroupId, SpaceId } from 'plaky115';",
      "let fetchCalls = 0;",
      "const c = new PlakyClient({ apiKey: 'test', fetch: async (_url, init) => { fetchCalls++; if (!(init.body instanceof FormData)) throw new Error('upload is not FormData'); const parts = init.body.getAll('file'); if (parts.length !== 1 || await parts[0].text() !== 'payload') throw new Error('bad upload part'); return new Response(JSON.stringify({ id: 2, name: 'x.txt' }), { status: 201, headers: { 'content-type': 'application/json' } }); } });",
      "if (typeof c.spaces.list !== 'function') throw new Error('missing spaces.list');",
      "if (!(c.itemGroups instanceof ItemGroupsResource)) throw new Error('missing ItemGroupsResource');",
      "if (!(c.itemFiles instanceof ItemFilesResource)) throw new Error('missing ItemFilesResource');",
      "if (SpaceId(1) !== 1 || ItemGroupId(2) !== 2 || ItemFileId(3) !== 3 || FolderId(4) !== 4) throw new Error('bad ID constructor');",
      "await c.itemFiles.upload({ spaceId: 1, boardId: 1, itemId: 1, file: new Blob(['payload']), fileName: 'x.txt' });",
      "if (fetchCalls !== 1) throw new Error('upload should make one injected fetch');",
    ].join(" "),
  ], { cwd: consumer });

  run("node", [
    "--input-type=module",
    "-e",
    "const sdk = await import('plaky115'); if (typeof sdk.PlakyClient !== 'function') throw new Error('missing PlakyClient'); const runtime = await import('plaky115/runtime/http.js'); if (typeof runtime.request !== 'function') throw new Error('missing runtime request');",
  ], { cwd: consumer });

  writeFileSync(
    join(consumer, "type-smoke.ts"),
    [
      "import type { PlakyOpenApiComponents, PlakyOpenApiOperations } from 'plaky115';",
      "import type { FolderIdType, FolderShape, ItemFileDownloadShape, ItemFileIdType, ItemFileShape, ItemFileUploadParams, ItemGroupCreateBody, ItemGroupIdType, ItemGroupShape } from 'plaky115';",
      "type Space = PlakyOpenApiComponents['schemas']['SpaceResponse'];",
      "const space: Space = {};",
      "type ListSpaces = PlakyOpenApiOperations['listSpaces'];",
      "const query: ListSpaces['parameters']['query'] = { expand: ['board'] };",
      "void space;",
      "void query;",
      "const groupId: ItemGroupIdType = 1 as ItemGroupIdType;",
      "const fileId: ItemFileIdType = 2 as ItemFileIdType;",
      "const folderId: FolderIdType = 3 as FolderIdType;",
      "const group: ItemGroupShape = { id: groupId };",
      "const file: ItemFileShape = { id: fileId };",
      "const folder: FolderShape = { id: folderId };",
      "const download: ItemFileDownloadShape = { url: 'https://example.test/file', expiresInSeconds: 60 };",
      "const body: ItemGroupCreateBody = { title: 'Backlog', color: '#123456' };",
      "const upload: ItemFileUploadParams = { spaceId: 1, boardId: 2, itemId: 3, file: new Blob(['x']) };",
      "void group; void file; void folder; void download; void body; void upload;",
      "import { PlakyApiError, PlakyClient, redact } from 'plaky115';",
      "import type { BoardShape, FetchLike, FieldShape, PlakyClientOptions, UserShape } from 'plaky115';",
      "import { PlakyNotFoundError } from 'plaky115/runtime/errors.js';",
      "import type { NormalizedProblemFamily } from 'plaky115/runtime/errors.js';",
      "import { request } from 'plaky115/runtime/http.js';",
      "import type { PlakyRequestOptions, RawRequest } from 'plaky115/runtime/http.js';",
      "declare const timeoutMs: number | undefined;",
      "declare const title: string | undefined;",
      "declare const signal: AbortSignal | undefined;",
      "const fetchLike: FetchLike = (input, init) => fetch(input, init);",
      "const options: PlakyClientOptions = { apiKey: async () => 'fixture', fetch: fetchLike, headers: { 'X-Consumer': '1' }, timeoutMs };",
      "const client = new PlakyClient(options);",
      "const fields: FieldShape[] = [{ type: 'FUTURE_FIELD', configuration: { precision: 2 } }];",
      "const board: BoardShape = { fields };",
      "const user: UserShape = { status: 'FUTURE_STATUS', type: 'FUTURE_TYPE' };",
      "export async function consume(): Promise<string | undefined> {",
      "  for (const field of (await client.boards.get({ spaceId: 1, boardId: 2 })).fields ?? []) {",
      "    if (field.type === 'STATUS') return field.configuration?.values?.[0]?.title;",
      "  }",
      "  try {",
      "    const item = await client.items.create({ spaceId: 1, boardId: 2, body: { title }, idempotencyKey: title }, { signal, timeoutMs });",
      "    return item.title;",
      "  } catch (error) {",
      "    if (error instanceof PlakyNotFoundError) { const family: NormalizedProblemFamily | undefined = error.problem?.family; return family; }",
      "    if (error instanceof PlakyApiError) return redact(error.message);",
      "    throw error;",
      "  }",
      "}",
      "const raw: RawRequest = { method: 'GET', path: '/v1/public/users/me' };",
      "const requestOptions: PlakyRequestOptions = { apiKey: 'fixture', serverURL: 'https://api.plaky.com', signal };",
      "export const pending = request<UserShape>(raw, requestOptions);",
      "void board; void user;",
    ].join("\n"),
  );
  // The published declarations are checked too (no skipLibCheck), as a strict
  // consumer would compile them: in a browser-style project with the DOM lib
  // under each module resolution, and in a Node-only project without it.
  const web = { lib: ["ES2022", "DOM", "DOM.Iterable"], types: [] };
  const typeChecks = [
    { name: "node16", module: "Node16", moduleResolution: "Node16", ...web },
    { name: "nodenext", module: "NodeNext", moduleResolution: "NodeNext", ...web },
    { name: "bundler", module: "ESNext", moduleResolution: "Bundler", ...web },
    {
      name: "nodenext without DOM", module: "NodeNext", moduleResolution: "NodeNext",
      lib: ["ES2022"], types: ["node"], typeRoots: [join(root, "sdk/node_modules/@types")],
    },
  ];
  const compilers = ["typescript", "typescript7"].map((name) => ({
    version: JSON.parse(readFileSync(join(root, "sdk/node_modules", name, "package.json"), "utf8")).version,
    bin: join(root, "sdk/node_modules", name, "bin/tsc"),
  }));
  for (const [index, { name, ...options }] of typeChecks.entries()) {
    const project = `tsconfig.${index}.json`;
    writeFileSync(join(consumer, project), JSON.stringify({
      compilerOptions: { noEmit: true, strict: true, exactOptionalPropertyTypes: true, target: "ES2022", ...options },
      files: ["type-smoke.ts"],
    }));
    for (const compiler of compilers) {
      run(process.execPath, [compiler.bin, "--pretty", "false", "-p", project], {
        cwd: consumer,
        label: `consumer type check (${name}, TypeScript ${compiler.version})`,
      });
    }
  }
  console.log(`package-consumer-smoke: types OK (${typeChecks.map((check) => check.name).join(", ")}; TypeScript ${compilers.map((compiler) => compiler.version).join(" and ")})`);

  assertImportFails(consumer, "plaky115/operations/list-spaces.js");
  assertImportFails(consumer, "plaky115/generated/operations/list-spaces.js");
  assertImportFails(consumer, "plaky115/generated/operations/upload-item-file.js");
  assertImportFails(consumer, "plaky115/client/item-files.js");
  assertImportFails(consumer, "plaky115/runtime/internal/request-builders.js");

  run("node", [
    "--input-type=module",
    "-e",
    "import { buildServer, createPlakyHttpHandler } from 'plaky115-mcp'; if (typeof buildServer !== 'function') throw new Error('missing buildServer'); const handler = createPlakyHttpHandler({ apiKey: 'fixture', mode: 'curated', scopes: ['read'], allowUnauthenticatedLocalhost: true }); await handler.close();",
  ], { cwd: consumer });

  run("node", ["node_modules/plaky115-mcp/bin/mcp-server.js", "--help"], { cwd: consumer });
  const shim = join("node_modules/.bin", process.platform === "win32" ? "mcp.cmd" : "mcp");
  run(shim, ["--help"], { cwd: consumer, shell: process.platform === "win32" });
  const [{ Client }, { StdioClientTransport }, { SkillsClient }] = await Promise.all([
    importMcpModule("client"), importMcpModule("client", "./stdio"), importMcpModule("client", "./ext/skills"),
  ]);
  const client = new Client({ name: "package-smoke", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["node_modules/plaky115-mcp/bin/mcp-server.js"], cwd: consumer,
    env: { PLAKY115_API_KEY: "package-smoke-fixture" },
  });
  try {
    const skills = new SkillsClient(client);
    await client.connect(transport);
    const { skills: entries } = await skills.list();
    if (!skills.supported || entries.length !== 2) throw new Error("installed skill catalog is incomplete");
    for (const entry of entries) {
      if (!(await skills.read(entry)).verified) throw new Error("installed skill failed verification");
    }
    const { contents } = await client.readResource({ uri: "plaky://docs/index" });
    if (!JSON.parse(contents[0].text).some(entry => entry.name === "op:getSubscriptions")) throw new Error("installed docs index is incomplete");
  } finally {
    await client.close();
  }
  console.log("package-consumer-smoke: OK");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

function pack(pkg, tarDir) {
  const stdout = run("npm", ["pack", "--json", "--pack-destination", tarDir], {
    cwd: join(root, pkg),
    stdout: "pipe",
  });
  const [entry] = JSON.parse(stdout);
  return join(tarDir, entry.filename);
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: options.cwd ?? root,
    shell: options.shell ?? false,
    encoding: "utf8",
    stdio: options.stdout === "pipe" ? ["ignore", "pipe", "pipe"] : "pipe",
  });
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error(`${options.label ?? `${cmd} ${args.join(" ")}`} failed`);
  }
  return result.stdout ?? "";
}

function assertImportFails(cwd, specifier) {
  const result = spawnSync("node", ["--input-type=module", "-e", `await import(${JSON.stringify(specifier)});`], {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
  });
  if (result.status === 0) {
    throw new Error(`${specifier} must not be importable from the published package`);
  }
  const output = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  if (!/ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_MODULE_NOT_FOUND|Cannot find package/.test(output)) {
    process.stderr.write(output);
    throw new Error(`${specifier} failed for an unexpected reason`);
  }
}

function readOption(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}
