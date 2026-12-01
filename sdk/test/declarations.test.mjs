import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const fromPackage = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

test("every published declaration entry point type-checks for a Node-only project without the DOM lib", () => {
  const { exports } = JSON.parse(readFileSync(fromPackage("package.json"), "utf8"));
  const entryPoints = Object.values(exports).flatMap((entry) => typeof entry === "string" ? [] : [fromPackage(entry.types)]);
  const program = ts.createProgram(entryPoints, {
    lib: ["lib.es2023.d.ts"],
    types: ["node"],
    typeRoots: [fromPackage("node_modules/@types")],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: false,
    noEmit: true,
  });
  const failures = ts.getPreEmitDiagnostics(program).map((diagnostic) =>
    `${diagnostic.file?.fileName.replace(fromPackage(""), "") ?? ""}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
  assert.ok(entryPoints.length > 1);
  assert.deepEqual(failures, []);
});
