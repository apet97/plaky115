#!/usr/bin/env node
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";

const bin = new URL("../mcp-server/bin/", import.meta.url);
const entry = new URL("mcp-server.js", bin);
mkdirSync(bin, { recursive: true });
writeFileSync(entry, '#!/usr/bin/env node\nimport "../esm/server/stdio.js";\n');
chmodSync(entry, 0o755);
