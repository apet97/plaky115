#!/usr/bin/env node
import { checkPackContents, packFiles } from "./lib/pack-files.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const PACKAGES = ["sdk", "mcp-server"];

function snapshotPath(pkg) {
  return join(root, pkg, ".packsnapshot");
}

function render(files) {
  return files.join("\n") + "\n";
}

const mode = process.argv.includes("--write") ? "write" : "check";

if (mode === "write") {
  for (const pkg of PACKAGES) {
    const files = packFiles(root, pkg);
    checkPackContents(pkg, files);
    writeFileSync(snapshotPath(pkg), render(files));
    console.log(`pack-snapshot WRITE ${pkg}: ${files.length} files`);
  }
  process.exit(0);
}

let drift = false;
for (const pkg of PACKAGES) {
  const path = snapshotPath(pkg);
  if (!existsSync(path)) {
    console.error(`${pkg}: missing .packsnapshot baseline (run npm run packsnapshot:write)`);
    drift = true;
    continue;
  }
  const baseline = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const current = packFiles(root, pkg);
  checkPackContents(pkg, current);
  const baseSet = new Set(baseline);
  const curSet = new Set(current);
  const added = current.filter((f) => !baseSet.has(f));
  const removed = baseline.filter((f) => !curSet.has(f));
  if (added.length === 0 && removed.length === 0) {
    console.log(`pack-snapshot OK ${pkg}: ${current.length} files`);
    continue;
  }
  drift = true;
  console.error(`pack-snapshot DRIFT ${pkg}:`);
  for (const f of added) console.error(`  + ${f}`);
  for (const f of removed) console.error(`  - ${f}`);
  console.error(`  update with: npm run packsnapshot:write`);
}

if (drift) process.exit(1);
