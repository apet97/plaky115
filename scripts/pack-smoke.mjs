#!/usr/bin/env node
import { checkPackContents, packFiles } from "./lib/pack-files.mjs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

for (const pkg of ["sdk", "mcp-server"]) {
  const files = packFiles(root, pkg);
  checkPackContents(pkg, files);
  console.log(`pack-smoke OK: ${pkg}=${files.length} files`);
}
