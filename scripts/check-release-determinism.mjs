#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { hashFile, verifyDigestManifest } from "./lib/release-artifacts.mjs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withOwnedTempDirectory, withOwnedWorktree, runBoundedCommand, sanitizedEnvironment } from "./lib/verification-runner.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const packages = ["sdk", "mcp-server"];

export function assertMatchingPacks(actual, expected) {
  if (actual.length !== expected.length || new Set(actual.map(row => row.package)).size !== expected.length) throw new Error("release package set mismatch");
  for (const pack of actual) {
    const record = expected.find(row => row.package === pack.package);
    if (!record || ["version", "sha256", "sha512"].some(key => pack[key] !== record[key])) {
      throw new Error(`release digest mismatch for ${pack.package}`);
    }
  }
}

export async function checkReleaseDeterminism(sourceRoot = root, manifestPath) {
  const manifest = manifestPath && await verifyDigestManifest(manifestPath);
  return withOwnedTempDirectory("plaky115-determinism-", async (temporaryRoot) => {
    const lanes = [];
    for (const lane of ["first", "second"]) {
      lanes.push(await withOwnedWorktree(sourceRoot, async (worktreeRoot) => {
        const output = join(temporaryRoot, lane);
        await mkdir(output, { recursive: true });
        const digests = [];
        for (const packageName of packages) {
          await runBoundedCommand(npmCommand(), ["--prefix", packageName, "run", "build"], {
            cwd: worktreeRoot,
            env: sanitizedEnvironment(),
            label: `determinism build ${lane} ${packageName}`,
          });
          const result = await runBoundedCommand(npmCommand(), ["pack", "--json", "--ignore-scripts", "--pack-destination", output], {
            cwd: join(worktreeRoot, packageName),
            env: sanitizedEnvironment(),
            label: `determinism pack ${lane} ${packageName}`,
          });
          const [entry] = JSON.parse(result.stdout);
          digests.push({ package: entry.name, version: entry.version, ...await hashFile(join(output, entry.filename)) });
        }
        return digests;
      }, { env: sanitizedEnvironment() }));
    }
    assertMatchingPacks(lanes[0], lanes[1]);
    if (manifest) for (const lane of lanes) assertMatchingPacks(lane, manifest.records);
    return { status: "deterministic", packages: lanes[0] };
  });
}

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: { manifest: { type: "string" } } });
  const result = await checkReleaseDeterminism(root, values.manifest);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
