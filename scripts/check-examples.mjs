#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
let failed = false;

function check(label, command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    failed = true;
    console.error(`syntax error in ${label}:\n${result.stderr || result.stdout}`);
  } else {
    console.log(`ok ${label}`);
  }
}

const sdkDir = join(root, "examples/sdk");
const sdkExamples = readdirSync(sdkDir).filter((f) => f.endsWith(".mjs")).sort();
for (const entry of sdkExamples) {
  check(`examples/sdk/${entry}`, process.execPath, ["--check", join(sdkDir, entry)]);
}

checkSdkTypes();

check("examples/cli/recipes.sh", "bash", ["-n", join(root, "examples/cli/recipes.sh")]);

checkMcpExample();

if (failed) process.exit(1);
console.log("check-examples OK");

function checkMcpExample() {
  const configPath = join(root, "examples/mcp/claude_desktop_config.json");
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    failed = true;
    console.error(`invalid MCP example config: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const server = config?.mcpServers?.plaky115;
  const args = server?.args;
  if (server?.command !== "npx" || !Array.isArray(args)) {
    failed = true;
    console.error("MCP example must use the npx package command");
    return;
  }
  const separator = args.indexOf("--");
  const packageIndex = args.indexOf("--package");
  const configuredPackage = packageIndex >= 0 ? args[packageIndex + 1] : undefined;
  const mcpIndex = separator >= 0 ? args.indexOf("mcp", separator + 1) : -1;
  if (separator < 0 || packageIndex < 0 || mcpIndex < 0 || configuredPackage !== "/absolute/path/to/mcp-server") {
    failed = true;
    console.error("MCP example must resolve one local package and the mcp binary");
    return;
  }
  const runtimeArgs = args.slice(mcpIndex + 1);
  if (runtimeArgs.includes("start") || runtimeArgs.some((value) => value === "--")) {
    failed = true;
    console.error("MCP example contains an unsupported positional command");
    return;
  }

  const packageRoot = resolve(root, "mcp-server");
  const binary = join(packageRoot, "bin/mcp-server.js");
  if (!existsSync(binary)) {
    if (!runBuild("sdk", ["run", "build"]) || !runBuild("mcp-server", ["run", "build"])) return;
  }
  if (!existsSync(binary)) {
    failed = true;
    console.error("MCP example binary was not produced");
    return;
  }

  const environment = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    PLAKY115_API_KEY: "",
    PLAKY115_API_KEY_AUTH: "",
    PLAKY115_BASE_URL: "",
  };
  const result = spawnSync(process.execPath, [binary, ...runtimeArgs, "--help"], {
    cwd: packageRoot,
    encoding: "utf8",
    env: environment,
    timeout: 10_000,
    maxBuffer: 64 * 1024,
  });
  if (result.status !== 0 || result.signal !== null) {
    failed = true;
    console.error(`MCP example failed to boot offline:\n${result.stderr || result.stdout}`);
    return;
  }
  if (!result.stdout.includes("PLAKY115_BASE_URL") || !result.stdout.includes("--server-url")) {
    failed = true;
    console.error("MCP help does not document host selection");
    return;
  }
  console.log("ok examples/mcp/claude_desktop_config.json (--help)");
}

// Type-checks the SDK examples and every `ts` block of the SDK README against
// the declarations the package publishes, resolved through its export map.
function checkSdkTypes() {
  const readme = "sdk/README.md";
  const compiler = join(root, "sdk/node_modules/typescript7/bin/tsc");
  if (!existsSync(compiler)) {
    failed = true;
    console.error("type check needs the SDK dependencies: run npm --prefix sdk ci");
    return;
  }
  if (!sdkBuildIsCurrent() && !runBuild("sdk", ["run", "build"])) return;

  const sdkPackage = JSON.parse(readFileSync(join(root, "sdk/package.json"), "utf8"));
  const paths = {};
  for (const [subpath, target] of Object.entries(sdkPackage.exports)) {
    if (typeof target?.types !== "string") continue;
    paths[`plaky115${subpath.slice(1)}`] = [join(root, "sdk", target.types)];
  }

  const work = mkdtempSync(join(tmpdir(), "plaky115-examples-"));
  try {
    const blocks = readmeBlocks(readme);
    for (const block of blocks) writeFileSync(join(work, block.file), block.source);
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        allowJs: true,
        checkJs: true,
        skipLibCheck: true,
        target: "ES2022",
        lib: ["ES2022"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        types: ["node"],
        typeRoots: [join(root, "sdk/node_modules/@types")],
        paths,
      },
      files: [...sdkExamples.map((entry) => join(sdkDir, entry)), ...blocks.map((block) => join(work, block.file))],
    }));
    const result = spawnSync(process.execPath, [compiler, "--pretty", "false", "-p", join(work, "tsconfig.json")], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
    });
    if (result.status !== 0) {
      failed = true;
      const output = `${result.stdout}${result.stderr}`.replace(
        /^.*?(readme-\d+\.mts)\((\d+),(\d+)\)/gm,
        (_match, file, line, column) => {
          const block = blocks.find((candidate) => candidate.file === file);
          return `${readme}:${block.line + Math.min(Number(line), block.lines)}:${column}`;
        },
      );
      console.error(`type error in the SDK examples or ${readme}:\n${output}`);
      return;
    }
    console.log(`ok types (${sdkExamples.length} SDK examples, ${blocks.length} ${readme} blocks)`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Each block is its own module. A block that continues an earlier one uses
// `client` or `PlakyClient` without declaring it, so those are declared after
// the block, which keeps its line numbers.
function readmeBlocks(readme) {
  const lines = readFileSync(join(root, readme), "utf8").split(/\r?\n/);
  const blocks = [];
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].trim() !== "```ts") continue;
    const end = lines.findIndex((line, at) => at > index && line.trim() === "```");
    const body = lines.slice(index + 1, end < 0 ? lines.length : end);
    const text = body.join("\n");
    const importsClient = /import\s*\{[^}]*\bPlakyClient\b[^}]*\}\s*from\s*["']plaky115["']/.test(text);
    const declaresClient = /^\s*(?:const|let|var)\s+client\b/m.test(text);
    const context = [
      importsClient ? "" : 'import { PlakyClient } from "plaky115";',
      declaresClient ? "" : "declare const client: PlakyClient;",
      "export {};",
    ].join("\n");
    blocks.push({
      file: `readme-${String(blocks.length + 1).padStart(2, "0")}.mts`,
      line: index + 1,
      lines: body.length,
      source: `${text}\n${context}\n`,
    });
    index = end < 0 ? lines.length : end;
  }
  return blocks;
}

function sdkBuildIsCurrent() {
  const built = join(root, "sdk/esm/index.d.ts");
  if (!existsSync(built)) return false;
  const builtAt = statSync(built).mtimeMs;
  const newerSource = (dir) => readdirSync(dir, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? newerSource(join(dir, entry.name)) : statSync(join(dir, entry.name)).mtimeMs > builtAt);
  return !newerSource(join(root, "sdk/src"));
}

function runBuild(packageName, args) {
  const result = spawnSync("npm", ["--prefix", packageName, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 64 * 1024,
  });
  if (result.status === 0) return true;
  failed = true;
  console.error(`${packageName} build failed:\n${result.stderr || result.stdout}`);
  return false;
}
