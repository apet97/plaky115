#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseGenerationOptions } from "./lib/generation-options.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const options = parseGenerationOptions(process.argv.slice(2), root);
const input = join(options.outputRoot, "openapi/plaky115-dx.openapi.yaml");
const output = join(options.outputRoot, "sdk/src/generated/types.ts");

mkdirSync(dirname(output), { recursive: true });

const require = createRequire(join(root, "sdk/package.json"));
const ts = require("typescript");
const { default: openapiTS, astToString } = require("openapi-typescript");
const futureAttributeType = ts.createSourceFile(
  "attribute.ts",
  'type FutureAttributeType = `${string & { readonly __unknownAttributeType: unique symbol }}`;',
  ts.ScriptTarget.Latest,
).statements[0].type;
const ast = await openapiTS(pathToFileURL(input), {
  alphabetize: true,
  immutable: true,
  transform(schema) {
    if (schema["x-plaky115-unknown-attribute-type"] === true) return futureAttributeType;
  },
});
const header = "// AUTO-GENERATED FILE. Do not edit by hand.";
const source = ts.createSourceFile(output, astToString(ast), ts.ScriptTarget.Latest);
const body = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }).printFile(source);
writeFileSync(output, `${header}\n${body}`);
console.log(`generate-types: wrote ${output}`);
