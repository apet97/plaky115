import { spawnSync } from "node:child_process";
import { join } from "node:path";

export function packFiles(root, pkg) {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json"], {
    cwd: join(root, pkg),
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`npm pack failed for ${pkg}: ${result.stderr}`);
  }
  const [parsed] = JSON.parse(result.stdout);
  return parsed.files.map((f) => f.path).sort();
}

const contents = {
  "sdk": {
    required: [
      "package.json",
      "README.md",
      "esm/index.js",
      "esm/index.d.ts",
      "esm/client/client.js",
    ],
    excluded: [
      "esm/generated/operations/list-spaces.js",
      "esm/generated/operation-table.js",
      "src/index.ts",
      "FUNCTIONS.md",
      "USAGE.md",
      "docs/models/space-response.md",
      "examples/spacesListSpaces.example.ts",
      "esm/funcs/spaces-get-spaces.js",
      "esm/sdk/sdk.js",
    ],
  },
  "mcp-server": {
    required: [
      "package.json",
      "README.md",
      "bin/mcp-server.js",
      "esm/server/index.js",
      "esm/tools/curated/index.js",
    ],
    excluded: [
      "src/server/index.ts",
      "FUNCTIONS.md",
      "USAGE.md",
      "docs/models/space-response.md",
      "examples/spacesGetSpaces.example.ts",
      "esm/mcp-server/plaky-curated-tools.js",
    ],
  },
};

export function checkPackContents(pkg, files) {
  for (const path of contents[pkg].required) {
    if (!files.includes(path)) throw new Error(`${pkg}: missing ${path}`);
  }
  for (const path of contents[pkg].excluded) {
    if (files.includes(path)) throw new Error(`${pkg}: must not include ${path}`);
  }
}
