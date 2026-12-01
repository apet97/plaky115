import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the derived OpenAPI contract passes the pinned standards validator", () => {
  const result = run("openapi/plaky115-dx.openapi.yaml");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /openapi-standards: OK/);
});

test("standards validation rejects invalid OpenAPI 3.1 response schemas", () => {
  const directory = mkdtempSync(join(tmpdir(), "plaky115-openapi-validation-"));
  try {
    const path = join(directory, "invalid.yaml");
    writeFileSync(path, [
      "openapi: 3.1.0",
      "info:",
      "  title: Fixture",
      "  version: 1.0.0",
      "paths:",
      "  /fixture:",
      "    get:",
      "      operationId: getFixture",
      "      responses:",
      "        '200':",
      "          description: OK",
      "          content:",
      "            application/json:",
      "              schema:",
      "                type: not-a-json-schema-type",
      "",
    ].join("\n"));

    const result = run(path);
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /not-a-json-schema-type|schema|response/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("standards validation rejects invalid dialect, parameter, security, discriminator, union, and response structures", () => {
  const fixtures = {
    dialect: [
      "jsonSchemaDialect: https://example.test/dialect",
      "paths:",
      "  /fixture:",
      "    get:",
      "      operationId: getFixture",
      "      responses:",
      "        '200': { description: OK }",
    ],
    parameter: [
      "paths:",
      "  /fixture:",
      "    get:",
      "      operationId: getFixture",
      "      parameters: [{ name: fixture }]",
      "      responses:",
      "        '200': { description: OK }",
    ],
    security: [
      "security: [{ apiKey: read }]",
      "paths:",
      "  /fixture:",
      "    get:",
      "      operationId: getFixture",
      "      responses:",
      "        '200': { description: OK }",
    ],
    discriminator: [
      "paths:",
      "  /fixture:",
      "    get:",
      "      operationId: getFixture",
      "      responses:",
      "        '200':",
      "          description: OK",
      "          content:",
      "            application/json:",
      "              schema:",
      "                type: object",
      "                discriminator: { propertyName: 1 }",
    ],
    "nullable-union": [
      "paths:",
      "  /fixture:",
      "    get:",
      "      operationId: getFixture",
      "      responses:",
      "        '200':",
      "          description: OK",
      "          content:",
      "            application/json:",
      "              schema: { type: [string, invalid] }",
    ],
    response: [
      "paths:",
      "  /fixture:",
      "    get:",
      "      operationId: getFixture",
      "      responses:",
      "        '200': {}",
    ],
  };

  for (const [name, body] of Object.entries(fixtures)) {
    const directory = mkdtempSync(join(tmpdir(), "plaky115-openapi-validation-"));
    try {
      const path = join(directory, `${name}.yaml`);
      writeFileSync(path, ["openapi: 3.1.0", "info:", "  title: Fixture", "  version: 1.0.0", ...body, ""].join("\n"));
      const result = run(path);
      assert.notEqual(result.status, 0, `${name} fixture unexpectedly passed`);
      assert.match(`${result.stdout}\n${result.stderr}`, /error|invalid|required|schema|parameter|security|discriminator|response|dialect|mapping/i, name);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

function run(path) {
  return spawnSync(process.execPath, ["scripts/validate-openapi.mjs", path], {
    cwd: root,
    encoding: "utf8",
  });
}

test("derived schema enforces known configurations and accepts future attribute types", () => {
  const require = createRequire(new URL("../sdk/package.json", import.meta.url));
  const { load } = require("js-yaml");
  const Ajv = require("@redocly/ajv/dist/2020").default;
  const spec = load(readFileSync(join(root, "openapi/plaky115-dx.openapi.yaml"), "utf8"));
  const source = load(readFileSync(join(root, "api-1.yaml"), "utf8"));
  assert.ok(spec.info.description.includes(source.info.description.trim()));
  assert.match(spec.info.description, /Field permissions/);
  assert.match(spec.info.description, /Unofficial Plaky115/);
  const schemas = spec.components.schemas;
  assert.equal(schemas.CommentRequest.properties.text.type, "string");
  assert.equal(schemas.CommentRequest.properties.text.minLength, 1);
  assert.equal(schemas.CommentResponse.properties.content.type, "string");
  const validate = new Ajv({ strict: false, validateFormats: false }).compile({
    components: spec.components, $ref: "#/components/schemas/ItemAttributeDefinition",
  });
  assert.equal(validate({ type: "DEPENDENCY", configuration: { mode: "STRICT" } }), true);
  assert.equal(validate({ type: "DEPENDENCY", configuration: { mode: "INVALID" } }), false);
  assert.equal(validate({ type: "DEPENDENCY" }), true);
  assert.equal(validate({ type: "FUTURE", configuration: { mode: "FUTURE" } }), true);
});

test("usage example responses satisfy their documented success schema", () => {
  const require = createRequire(new URL("../sdk/package.json", import.meta.url));
  const Ajv = require("@redocly/ajv/dist/2020").default;
  const spec = require("js-yaml").load(readFileSync(join(root, "openapi/plaky115-dx.openapi.yaml"), "utf8"));
  const ajv = new Ajv({ strict: false, validateFormats: false });
  const checked = [];
  for (const operation of Object.values(spec.paths).flatMap(Object.values)) {
    const example = operation["x-plaky115-usage-example"]?.response;
    if (example === undefined) continue;
    const schemas = Object.entries(operation.responses).filter(([status]) => status.startsWith("2"))
      .flatMap(([, response]) => Object.values(response.content ?? {})).map(({ schema }) => schema);
    assert.equal(schemas.length, 1, operation.operationId);
    const validate = ajv.compile({ components: spec.components, allOf: schemas });
    assert.equal(validate(example), true, `${operation.operationId}: ${JSON.stringify(validate.errors)}`);
    checked.push(operation.operationId);
  }
  assert.ok(checked.includes("createItemComment") && checked.includes("createItem"));
});

test("generated attribute fields narrow by type and reject invalid dependency modes", t => {
  const directory = mkdtempSync(join(tmpdir(), "plaky115-attribute-types-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const fixture = join(directory, "attribute.ts");
  writeFileSync(fixture, [
    `import type { components } from ${JSON.stringify(join(root, "sdk/src/generated/types.js"))};`,
    'type Attribute = components["schemas"]["ItemAttributeDefinition"];',
    "declare const a: Attribute;",
    'const link: Extract<Attribute, { type: "LINK" }> = { type: "LINK" };',
    "const key: string | undefined = a.key;",
    'if (a.type === "DEPENDENCY") { const mode = a.configuration?.mode; }',
    'declare const field: components["schemas"]["ItemFieldResponse"];',
    'if (field.type === "DEPENDENCY") { const value: unknown = field.value; }',
    'const unedited: components["schemas"]["CommentResponse"] = { updatedAt: null };',
    'const undescribed: components["schemas"]["ItemFileResponse"] = { description: null };',
    '// @ts-expect-error invalid dependency mode',
    'const invalid: Attribute = { type: "DEPENDENCY", configuration: { mode: "INVALID" } };',
  ].join("\n"));
  const result = spawnSync(join(root, "sdk/node_modules/.bin/tsc"), ["--noEmit", "--strict", "--skipLibCheck", fixture], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
