import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { buildCobraCommand, buildGoOperations, buildGoRunners, buildRawRoot } from "./lib/codegen-cli.mjs";
import { assertRequestDescriptorKeys, describeOperation, requestDescriptorKeys } from "./lib/codegen-common.mjs";
import { buildRawToolModule } from "./lib/codegen-mcp.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

const cases = [
  ["cli-read.go", operation({
    operationId: "getWidget",
    path: "/v1/widgets/{widgetId}",
    parameters: [
      parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.\nRequired by the API."),
      parameter("status", "query", { type: "string", enum: ["OPEN", "DONE"] }, false, "Status filter."),
      parameter("limit", "query", { type: "integer", format: "int32" }, false, "Result limit."),
      parameter("cursor", "query", { type: "integer", format: "int64" }, false, "Numeric cursor."),
      parameter("labels", "query", { type: "array", items: { type: "string" } }, false, "Labels to match."),
    ],
  })],
  ["cli-json-write.go", operation({
    operationId: "createWidget",
    method: "POST",
    path: "/v1/widgets",
    request: { kind: "json", required: true, mediaType: "application/json" },
    success: { status: 201, kind: "json-object", mediaType: "application/json" },
    scopes: ["write"],
    readOnly: false,
    idempotent: false,
    mutation: true,
  })],
  ["cli-archive.go", operation({
    operationId: "archiveWidget",
    method: "PUT",
    path: "/v1/widgets/{widgetId}/archive",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
    success: { status: 200, kind: "void" },
    scopes: ["write", "destructive"],
    readOnly: false,
    destructive: true,
    confirmation: "destructive",
    mutation: true,
  })],
  ["cli-upload.go", operation({
    operationId: "uploadWidgetFile",
    method: "POST",
    path: "/v1/widgets/{widgetId}/files",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
    request: {
      kind: "multipart",
      required: true,
      mediaType: "multipart/form-data",
      parts: [{ name: "file", required: true, type: "string", format: "binary" }],
    },
    success: { status: 201, kind: "json-object", mediaType: "application/json" },
    scopes: ["write"],
    readOnly: false,
    idempotent: false,
    mutation: true,
  })],
  ["cli-delete.go", operation({
    operationId: "deleteWidget",
    method: "DELETE",
    path: "/v1/widgets/{widgetId}",
    parameters: [parameter("widgetId", "path", { type: "string" }, true, "Widget identifier.")],
    success: { status: 204, kind: "void" },
    scopes: ["write", "destructive"],
    readOnly: false,
    destructive: true,
    confirmation: "destructive",
    mutation: true,
  })],
];

for (const [fixture, metadata] of cases) {
  test(`CLI generator exact golden: ${fixture}`, () => {
    const expected = readFileSync(join(root, "test/fixtures/codegen", fixture), "utf8");
    assert.equal(buildCobraCommand(metadata), expected);
  });
}

test("CLI generator uses the operation description as the long help and the summary as the short", () => {
  const description = 'Replace the value. {"value": null} clears it, except where the API rejects null (HTTP 400).';
  const source = buildCobraCommand(operation({ description }));
  assert.ok(source.includes(`\t\tShort: "getWidget fixture",\n\t\tLong:  ${JSON.stringify(description)},\n`), source);
  for (const missing of [undefined, "", "  ", 7]) {
    assert.throws(() => buildCobraCommand({ ...operation(), description: missing }), /getWidget: description must be a non-empty string/);
  }
});

test("CLI transport and confirmation flags do not use HTTP method heuristics", () => {
  const source = readFileSync(join(root, "scripts/lib/codegen-cli.mjs"), "utf8");
  const cobraSource = source.slice(0, source.indexOf("export function buildRawRoot"));
  assert.doesNotMatch(cobraSource, /op\.method\s*[!=]==?\s*["'](?:GET|DELETE)["']/);
  assert.doesNotMatch(cobraSource, /pathParams\(op\.path\)/);
});

test("Go operation methods are an exact golden and valid gofmt input", () => {
  const generated = buildGoOperations(cases.map(([, metadata]) => metadata));
  const expected = readFileSync(join(root, "test/fixtures/codegen/cli-operations-v2.go"), "utf8");
  assert.equal(generated, expected);
  assertGofmt(generated);
});

test("Go runners are an exact golden and valid gofmt input", () => {
  const generated = buildGoRunners(cases.map(([, metadata]) => metadata));
  const expected = readFileSync(join(root, "test/fixtures/codegen/cli-runners-v2.go"), "utf8");
  assert.equal(generated, expected);
  assertGofmt(generated);
  assert.match(generated, /RunUploadWidgetFile/);
  assert.match(generated, /defer upload\.Close\(\)/);
  assert.doesNotMatch(generated, /io\.ReadAll/);
});

test("Go generators thread descriptor request, response, and integer bounds", () => {
  const metadata = operation({
    operationId: "createBoundedWidget",
    method: "POST",
    request: {
      kind: "json",
      required: true,
      rootKind: "object",
      requiredProperties: ["title", "color"],
    },
    success: {
      status: 201,
      kind: "json-object",
      rootKind: "object",
      createdIdPointer: "$.id",
    },
    parameters: [parameter("page", "query", { type: "integer", minimum: 1, maximum: 10 }, false, "Page.")],
  });
  const operations = buildGoOperations([metadata]);
  const runners = buildGoRunners([metadata]);
  assert.match(operations, /opts\.Page != 0 && opts\.Page < 1/);
  assert.ok(operations.includes([
    "var CreateBoundedWidgetBody = BodySchema{Required: true, Fields: []BodyField{",
    '\t{Name: "title", Required: true},',
    '\t{Name: "color", Required: true},',
    "}}",
  ].join("\n")));
  assert.match(operations, /jsonBody, err := CreateBoundedWidgetBody\.Normalize\(opts\.JSONBody\)/);
  assert.match(operations, /ValidateResponseShape\("createBoundedWidget", "json-object", out, \[\]string\{\}, true, false\)/);
  assert.match(runners, /jsonBodyFlag\(cmd, plakysdk\.CreateBoundedWidgetBody\)/);
  assert.match(runners, /optionalIntFlag\(cmd, "page", 1, 10\)/);
  assertGofmt(operations);
  assertGofmt(runners);
});

test("Go body schemas carry every constraint the metadata states and refuse what they cannot enforce", () => {
  const widget = (request) => operation({
    operationId: "moveWidget",
    method: "POST",
    request: { kind: "json", required: true, rootKind: "object", ...request },
    success: { status: 200, kind: "void" },
    mutation: true,
  });
  const operations = buildGoOperations([widget({
    requiredProperties: ["title", "color", "payload", "groupId"],
    requiredScalarSchemas: {
      title: { type: "string", minLength: 1, maxLength: 255 },
      color: { type: "string" },
      groupId: { type: "integer", format: "int64" },
    },
    targetIdProperties: ["groupId", "parentId"],
  })]);
  assert.ok(operations.includes([
    "// MoveWidgetBody states the request-body constraints of moveWidget.",
    "var MoveWidgetBody = BodySchema{Required: true, Fields: []BodyField{",
    '\t{Name: "title", Required: true, Kind: BodyString, MinLength: 1, MaxLength: 255},',
    '\t{Name: "color", Required: true, Kind: BodyString},',
    '\t{Name: "payload", Required: true},',
    '\t{Name: "groupId", Required: true, Kind: BodyID},',
    '\t{Name: "parentId", Kind: BodyID},',
    "}}",
  ].join("\n")), operations);
  assertGofmt(operations);

  const open = buildGoOperations([widget({ requiredProperties: [] })]);
  assert.match(open, /\nvar MoveWidgetBody = BodySchema\{Required: true\}\n/);
  assertGofmt(open);

  for (const [schema, reason] of [
    [{ type: "string", pattern: "^a" }, /title uses unsupported keyword pattern/],
    [{ type: "string", enum: ["a"] }, /title uses unsupported keyword enum/],
    [{ type: "string", maxLength: 0 }, /title has maxLength 0/],
    [{ type: "integer", minimum: 1 }, /title has unsupported type integer/],
    [{ type: "boolean" }, /title has unsupported type boolean/],
  ]) {
    assert.throws(() => buildGoOperations([widget({
      requiredProperties: ["title"], requiredScalarSchemas: { title: schema },
    })]), reason);
  }
  assert.throws(() => buildGoOperations([widget({
    requiredProperties: ["groupId"],
    requiredScalarSchemas: { groupId: { type: "integer", format: "int64", minimum: 1 } },
    targetIdProperties: ["groupId"],
  })]), /groupId is an ID with a schema other than a plain int64/);
});

test("Go body schemas enforce the ID-array and file-name descriptors and refuse a shape they do not know", () => {
  const widget = (request) => operation({
    operationId: "renameWidget",
    method: "PUT",
    request: { kind: "json", required: true, rootKind: "object", ...request },
    success: { status: 200, kind: "void" },
    mutation: true,
  });
  const operations = buildGoOperations([widget({
    requiredProperties: ["name", "userIds", "groupId"],
    requiredScalarSchemas: { name: { type: "string", minLength: 1, maxLength: 255 }, groupId: { type: "integer", format: "int64" } },
    targetIdProperties: ["groupId"],
    idArrayProperties: ["teamIds", "userIds"],
    fileNameProperties: ["name"],
  })]);
  // Required properties keep the metadata order; an optional ID array follows them.
  assert.ok(operations.includes([
    "var RenameWidgetBody = BodySchema{Required: true, Fields: []BodyField{",
    '\t{Name: "name", Required: true, Kind: BodyString, MinLength: 1, MaxLength: 255, FileName: true},',
    '\t{Name: "userIds", Required: true, Kind: BodyIDArray},',
    '\t{Name: "groupId", Required: true, Kind: BodyID},',
    '\t{Name: "teamIds", Kind: BodyIDArray},',
    "}}",
  ].join("\n")), operations);
  assertGofmt(operations);

  const name = { requiredProperties: ["name"], requiredScalarSchemas: { name: { type: "string" } } };
  for (const [request, reason] of [
    [{ idArrayProperties: [] }, /renameWidget: request\.idArrayProperties must be a non-empty list of distinct property names/],
    [{ idArrayProperties: "userIds" }, /request\.idArrayProperties must be a non-empty list of distinct property names/],
    [{ idArrayProperties: ["userIds", "userIds"] }, /request\.idArrayProperties must be a non-empty list of distinct property names/],
    [{ idArrayProperties: [""] }, /request\.idArrayProperties must be a non-empty list of distinct property names/],
    [{ idArrayProperties: [7] }, /request\.idArrayProperties must be a non-empty list of distinct property names/],
    [{ idArrayProperties: ["groupId"], targetIdProperties: ["groupId"] }, /request\.idArrayProperties names groupId, which is also a target ID or has a scalar schema/],
    [{ ...name, idArrayProperties: ["name"] }, /request\.idArrayProperties names name, which is also a target ID or has a scalar schema/],
    [{ ...name, fileNameProperties: [] }, /request\.fileNameProperties must be a non-empty list of distinct property names/],
    [{ ...name, fileNameProperties: ["name", "name"] }, /request\.fileNameProperties must be a non-empty list of distinct property names/],
    [{ ...name, fileNameProperties: ["title"] }, /request\.fileNameProperties names title, which is not a required string property/],
    [{ requiredProperties: ["name"], fileNameProperties: ["name"] }, /request\.fileNameProperties names name, which is not a required string property/],
    [{ requiredProperties: ["name"], requiredScalarSchemas: { name: { type: "integer", format: "int64" } }, targetIdProperties: ["name"], fileNameProperties: ["name"] },
      /request\.fileNameProperties names name, which is not a required string property/],
  ]) {
    assert.throws(() => buildGoOperations([widget(request)]), reason, JSON.stringify(request));
  }
  // A descriptor on a body that is not a JSON object has nothing to apply to.
  assert.throws(() => buildGoOperations([operation({
    operationId: "renameWidget", method: "PUT", mutation: true, success: { status: 200, kind: "void" },
    request: { kind: "none", idArrayProperties: ["userIds"] },
  })]), /renameWidget: request\.idArrayProperties needs a JSON object body/);

  // The accepted contract: exactly these operations carry the descriptors.
  const metadata = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8")).operations;
  const generated = buildGoOperations(metadata);
  for (const line of [
    '\t{Name: "subscribedTeamIds", Kind: BodyIDArray},',
    '\t{Name: "subscribedUserIds", Kind: BodyIDArray},',
    '\t{Name: "userIds", Required: true, Kind: BodyIDArray},',
    '\t{Name: "teamIds", Required: true, Kind: BodyIDArray},',
    '\t{Name: "name", Required: true, Kind: BodyString, MinLength: 1, MaxLength: 255, FileName: true},',
  ]) {
    assert.equal(generated.split(line).length, 2, line);
  }
  assert.equal(generated.split("BodyIDArray").length, 5);
  assert.equal(generated.split("FileName: true").length, 2);
});

test("Go generators enforce and advertise array item enums for both array serializations", () => {
  const items = { type: "string", enum: ["board", "group"] };
  const metadata = operation({
    operationId: "listExpandedWidgets",
    parameters: [
      parameter("expand", "query", { type: "array", items }, false, "Relationships to expand.", false),
      parameter("kinds", "query", { type: "array", items, uniqueItems: true }, false, "Kinds to match."),
    ],
  });
  const operations = buildGoOperations([metadata]);
  const runners = buildGoRunners([metadata]);
  for (const generated of [operations, runners]) {
    assert.match(generated, /for _, entry := range strings\.Split\(value, ","\) \{\n\t+switch entry \{\n\t+case "board", "group":\n\t+default:\n\t+return (?:nil, )?fmt\.Errorf\("invalid expand"\)/);
    assert.match(generated, /entry := value\n\t+switch entry \{\n\t+case "board", "group":\n\t+default:\n\t+return (?:nil, )?fmt\.Errorf\("invalid kinds"\)/);
    assert.match(generated, /kinds must contain unique values/);
    assert.match(generated, /^\t"strings"$/m);
    assertGofmt(generated);
  }
  assert.match(buildCobraCommand(metadata), /StringArray\("expand", nil, "Relationships to expand\. Allowed values: board, group\."\)/);
});

test("generated per-field response checks are response-contract failures", () => {
  const read = operation({ operationId: "getWidget", success: { status: 200, kind: "json-object", optionalArrayProperties: ["fields", "tags"] } });
  const operations = buildGoOperations([read]);
  assert.match(operations, /if err := ValidateOptionalArrays\("getWidget", out, "fields", "tags"\); err != nil \{\n\t\treturn nil, err\n\t\}/);
  assert.doesNotMatch(operations, /must be an array/);
  assertGofmt(operations);
});

test("generated raw root rejects an unknown subcommand and prints help when bare", () => {
  const generated = buildRawRoot(cases.map(([, metadata]) => metadata));
  assert.match(generated, /root := &cobra\.Command\{\n\t\tUse:\s+"raw",\n\t\tShort:[^\n]+\n\t\tArgs:\s+cobra\.NoArgs,\n\t\tRunE:\s+func\(cmd \*cobra\.Command, _ \[\]string\) error \{ return cmd\.Help\(\) \},\n\t\}/);
  assertGofmt(generated);
  const handWritten = readFileSync(join(root, "cli/internal/cli/root.go"), "utf8");
  assert.doesNotMatch(handWritten, /rejectUnknownSubcommands|rawRoot\.(?:Args|RunE)/);
});

test("both generators refuse a request descriptor key that is not classified for them", () => {
  const widget = (request = {}) => operation({
    operationId: "renameWidget",
    method: "PUT",
    request: { kind: "json", required: true, mediaType: "application/json", rootKind: "object", requiredProperties: [], allowEmptyObject: true, ...request },
    success: { status: 200, kind: "void" },
    mutation: true,
  });
  const builders = { buildCobraCommand, buildGoOperations: (op) => buildGoOperations([op]), buildGoRunners: (op) => buildGoRunners([op]) };
  for (const [name, build] of Object.entries(builders)) {
    assert.doesNotThrow(() => build(widget()), name);
    assert.throws(() => build(widget({ futureRule: ["name"] })),
      /renameWidget: the cli generator does not classify request\.futureRule; add it to requestDescriptorKeys in scripts\/lib\/codegen-common\.mjs/, name);
  }

  // A key one generator enforces is unknown to the other until it is classified there too.
  const oneSided = { ...requestDescriptorKeys, mcpOnlyRule: { mcp: "enforces" }, cliOnlyRule: { cli: "ignores", why: "fixture" } };
  assert.doesNotThrow(() => assertRequestDescriptorKeys(widget({ mcpOnlyRule: true }), "mcp", oneSided));
  assert.throws(() => assertRequestDescriptorKeys(widget({ mcpOnlyRule: true }), "cli", oneSided), /the cli generator does not classify request\.mcpOnlyRule/);
  assert.doesNotThrow(() => assertRequestDescriptorKeys(widget({ cliOnlyRule: true }), "cli", oneSided));
  assert.throws(() => assertRequestDescriptorKeys(widget({ cliOnlyRule: true }), "mcp", oneSided), /the mcp generator does not classify request\.cliOnlyRule/);
  assert.throws(() => assertRequestDescriptorKeys(widget(), "sdk"), /unknown generator sdk/);

  // An ignored key may still state something the generated code would not honour.
  for (const [request, reason] of [
    [{ rootKind: "array" }, /renameWidget: request\.rootKind states what neither generator produces: a JSON request body is generated as an object/],
    [{ mediaType: "application/merge-patch+json" }, /renameWidget: request\.mediaType states what neither generator produces/],
    [{ allowEmptyObject: false }, /renameWidget: request\.allowEmptyObject states what neither generator produces/],
    [{ requiredProperties: ["name"] }, /renameWidget: request\.allowEmptyObject states what neither generator produces/],
  ]) {
    assert.throws(() => buildGoOperations([widget(request)]), reason, JSON.stringify(request));
  }

  // The tracked table classifies every key for both generators and says why a key is ignored.
  for (const [key, handling] of Object.entries(requestDescriptorKeys)) {
    for (const generator of ["cli", "mcp"]) assert.ok(["enforces", "ignores"].includes(handling[generator]), `${key} for ${generator}`);
    const ignored = handling.cli === "ignores" || handling.mcp === "ignores";
    assert.equal(typeof handling.why === "string" && handling.why !== "", ignored, `${key} states why it is ignored`);
  }
  const metadata = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8")).operations;
  const used = new Set(metadata.flatMap((entry) => Object.keys(entry.request)));
  assert.deepEqual([...used].sort(), Object.keys(requestDescriptorKeys).sort(), "the table lists exactly the keys the metadata uses");
  for (const entry of metadata) {
    for (const generator of ["cli", "mcp"]) assert.doesNotThrow(() => assertRequestDescriptorKeys(entry, generator), entry.operationId);
  }
});

const cliBuilders = { buildCobraCommand, buildGoOperations: (op) => buildGoOperations([op]), buildGoRunners: (op) => buildGoRunners([op]) };

test("the CLI generator refuses a parameter keyword the generated Go would not enforce", () => {
  const widgets = (value, location = "query") => operation({
    operationId: "listWidgets",
    path: location === "path" ? "/v1/widgets/{value}" : "/v1/widgets",
    parameters: [value],
  });
  const one = (schema, location = "query", explode = true) => parameter("value", location, schema, location === "path", "A value.", explode);
  const strings = { type: "array", items: { type: "string" } };

  // Every shape the generated Go applies in full, `default` among them: neither generator sends a default.
  for (const [schema, location, explode] of [
    [{ type: "string" }], [{ type: "string", enum: ["OPEN", "DONE"], default: "OPEN" }],
    [{ type: "integer" }], [{ type: "integer", format: "int32", minimum: 1, maximum: 2147483647, default: 50 }], [{ type: "integer", format: "int64" }],
    [{ type: "number" }], [{ type: "boolean" }],
    [strings], [{ ...strings, uniqueItems: true }], [{ type: "array", items: { type: "string", enum: ["board", "group"] } }, "query", false],
    [{ type: "string" }, "path"], [{ type: "integer", format: "int64" }, "path"],
  ]) {
    const metadata = widgets(one(schema, location, explode), location);
    for (const [name, build] of Object.entries(cliBuilders)) assert.doesNotThrow(() => build(metadata), `${name} ${JSON.stringify(schema)}`);
  }

  // Raw MCP turns each of these into a Zod rule, or would: the Go output was the same with and without them.
  for (const [schema, keyword, location, explode] of [
    [{ type: "string", pattern: "^[a-z]+$" }, "schema keyword pattern"],
    [{ type: "string", maxLength: 10 }, "schema keyword maxLength"],
    [{ type: "string", minLength: 1 }, "schema keyword minLength"],
    [{ type: "string", format: "date-time" }, "schema keyword format"],
    [{ type: "integer", exclusiveMaximum: 1001 }, "schema keyword exclusiveMaximum"],
    [{ type: "integer", minimum: 0, exclusiveMinimum: true }, "schema keyword exclusiveMinimum"],
    [{ type: "integer", multipleOf: 5 }, "schema keyword multipleOf"],
    [{ type: "integer", enum: [1, 2] }, "schema keyword enum"],
    [{ type: "integer", format: "int64", minimum: 1 }, "schema keyword minimum"],
    [{ type: "integer", format: "int64", maximum: 9 }, "schema keyword maximum"],
    [{ type: "number", minimum: 0 }, "schema keyword minimum"],
    [{ type: "number", maximum: 1 }, "schema keyword maximum"],
    [{ type: "number", multipleOf: 0.5 }, "schema keyword multipleOf"],
    [{ type: "boolean", enum: [true] }, "schema keyword enum"],
    [{ ...strings, maxItems: 3 }, "schema keyword maxItems"],
    [{ ...strings, minItems: 1 }, "schema keyword minItems"],
    [{ ...strings, enum: [["a"]] }, "schema keyword enum"],
    [{ ...strings, uniqueItems: true }, "schema keyword uniqueItems", "query", false],
    [{ type: "array", items: { type: "string", maxLength: 10 } }, "items keyword maxLength"],
    [{ type: "array", items: { type: "string", minLength: 1 } }, "items keyword minLength"],
    [{ type: "array", items: { type: "string", pattern: "^x" } }, "items keyword pattern"],
    [{ type: "string", pattern: "^[0-9a-f]+$" }, "schema keyword pattern", "path"],
    [{ type: "string", maxLength: 36 }, "schema keyword maxLength", "path"],
    [{ type: "integer", format: "int64", minimum: 1 }, "schema keyword minimum", "path"],
  ]) {
    const metadata = widgets(one(schema, location, explode), location);
    const refusal = `listWidgets: ${location ?? "query"} parameter value uses the ${keyword}, which the generated Go does not enforce; implement it in scripts/lib/codegen-cli.mjs before generating`;
    for (const [name, build] of Object.entries(cliBuilders)) {
      assert.throws(() => build(metadata), (error) => error.message === refusal, `${name} ${JSON.stringify(schema)} ${location ?? "query"}`);
    }
  }

  // A value the generated Go cannot state, and a key beside the schema.
  for (const [value, reason] of [
    [one({ type: "string", enum: [] }), /query parameter value has an enum that is not a list of distinct strings/],
    [one({ type: "string", enum: ["a", 1] }), /query parameter value has an enum that is not a list of distinct strings/],
    [one({ type: "array", items: { type: "string", enum: ["a", "a"] } }), /query parameter value has an enum that is not a list of distinct strings/],
    [one({ type: "integer", minimum: 1.5 }), /query parameter value has a minimum that is not an integer/],
    [one({ type: "integer", maximum: "10" }), /query parameter value has a maximum that is not an integer/],
    [one({ type: "integer", format: "uint8" }), /query parameter value has the integer format uint8/],
    [one({ ...strings, uniqueItems: "yes" }), /query parameter value has a uniqueItems that is not a boolean/],
    [{ ...one({ type: "string" }), allowReserved: true }, /query parameter value has the key allowReserved, which the generated Go does not enforce/],
    [{ ...one({ type: "string" }), allowEmptyValue: true }, /query parameter value has the key allowEmptyValue, which the generated Go does not enforce/],
    [one({ type: "integer" }, "path"), /path parameter value is neither a string nor an int64/],
    [{ ...one({ type: "string" }, "path"), required: false }, /path parameter value is not required/],
  ]) {
    for (const [name, build] of Object.entries(cliBuilders)) assert.throws(() => build(widgets(value, value.in)), reason, `${name} ${JSON.stringify(value)}`);
  }

  // The tracked metadata uses nothing the generated Go drops.
  const tracked = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8")).operations;
  for (const entry of tracked) assert.doesNotThrow(() => buildCobraCommand(entry), entry.operationId);
});

test("the CLI generator enforces a required query parameter", () => {
  const metadata = operation({
    operationId: "searchWidgets",
    parameters: [
      parameter("term", "query", { type: "string" }, true, "Search term."),
      parameter("limit", "query", { type: "integer", format: "int32", minimum: 0, maximum: 100 }, true, "Result limit."),
      parameter("after", "query", { type: "integer", format: "int64" }, true, "Cursor."),
      parameter("score", "query", { type: "number" }, true, "Score."),
      parameter("open", "query", { type: "boolean" }, true, "Open only."),
      parameter("labels", "query", { type: "array", items: { type: "string" } }, true, "Labels."),
      parameter("kinds", "query", { type: "array", items: { type: "string", enum: ["a", "b"] } }, true, "Kinds.", false),
      parameter("note", "query", { type: "string" }, false, "Optional note."),
      parameter("page", "query", { type: "integer", format: "int32", minimum: 1, maximum: 10 }, false, "Optional page."),
    ],
  });
  const runners = buildGoRunners([metadata]);
  const operations = buildGoOperations([metadata]);
  const command = buildCobraCommand(metadata);
  assertGofmt(runners);
  assertGofmt(operations);

  // The command refuses to run without the flag, whatever its type.
  for (const flag of ["term", "limit", "after", "score", "open", "labels", "kinds"]) {
    assert.ok(runners.includes(`\tif !cmd.Flags().Changed("${flag}") {\n\t\treturn fmt.Errorf("--${flag} is required")\n\t}\n`), `runner requires --${flag}:\n${runners}`);
    assert.match(command, new RegExp(`"${flag}", [^\\n]*\\(required\\)"\\)`));
  }
  for (const flag of ["note", "page"]) {
    assert.ok(!runners.includes(`--${flag} is required`));
    assert.doesNotMatch(command, new RegExp(`"${flag}", [^\\n]*\\(required\\)`));
  }
  assert.match(runners, /^\t"fmt"$/m);

  // The request always carries it: a required string or integer is sent even when it is "" or 0.
  assert.ok(operations.includes('\tquery.Set("term", opts.Term)\n'), operations);
  assert.doesNotMatch(operations, /if opts\.Term != ""/);
  assert.ok(operations.includes('\tquery.Set("limit", fmt.Sprintf("%d", opts.Limit))\n'));
  assert.doesNotMatch(operations, /if opts\.Limit != 0/);
  assert.ok(operations.includes("\tif opts.Limit < 0 {\n"), "a required integer has no zero that means unset");
  for (const [field, name] of [["After", "after"], ["Score", "score"], ["Open", "open"]]) {
    assert.ok(operations.includes(`\tif opts.${field} == nil {\n\t\treturn nil, fmt.Errorf("searchWidgets: ${name} is required")\n\t}\n`), `${name}:\n${operations}`);
  }
  for (const [field, name] of [["Labels", "labels"], ["Kinds", "kinds"]]) {
    assert.ok(operations.includes(`\tif len(opts.${field}) == 0 {\n\t\treturn nil, fmt.Errorf("searchWidgets: ${name} is required")\n\t}\n`), `${name}:\n${operations}`);
  }
  // An optional parameter is sent when it was given: the next test states how each kind tells.
  assert.ok(operations.includes('\tif opts.Note != nil {\n\t\tquery.Set("note", *opts.Note)\n\t}\n'));
  assert.ok(operations.includes("\tif opts.Page != 0 && opts.Page < 1 {\n"));

  // A required array of plain strings is the only fmt user in its file.
  const labelsOnly = operation({ operationId: "labelWidgets", success: { status: 200, kind: "void" },
    parameters: [parameter("labels", "query", { type: "array", items: { type: "string" } }, true, "Labels.")] });
  assert.match(buildGoOperations([labelsOnly]), /^\t"fmt"$/m);
  assert.match(buildGoOperations([labelsOnly]), /return fmt\.Errorf\("labelWidgets: labels is required"\)/);
  assert.match(buildGoRunners([labelsOnly]), /^\t"fmt"$/m);
});

// A query flag the caller gave is sent or refused, never read back as "not
// given". The zero value of an option can stand for "not given" only where
// the schema refuses that value; everywhere else the option is a pointer the
// runner sets when the flag was given.
test("the CLI generator sends an optional parameter given as \"\" or 0 where the schema admits it", () => {
  const metadata = operation({
    operationId: "searchWidgets",
    parameters: [
      parameter("note", "query", { type: "string" }, false, "Note."),
      parameter("mode", "query", { type: "string", enum: ["", "strict"] }, false, "Mode."),
      parameter("kind", "query", { type: "string", enum: ["a", "b"] }, false, "Kind."),
      parameter("offset", "query", { type: "integer", format: "int32", minimum: 0, maximum: 100 }, false, "Offset."),
      parameter("shift", "query", { type: "integer", format: "int32" }, false, "Shift."),
      parameter("below", "query", { type: "integer", format: "int32", maximum: -1 }, false, "Below."),
      parameter("page", "query", { type: "integer", format: "int32", minimum: 1, maximum: 10 }, false, "Page."),
      parameter("term", "query", { type: "string" }, true, "Term."),
      parameter("widgetKey", "query", { type: "string", enum: ["a"] }, true, "Key."),
    ],
  });
  const runners = buildGoRunners([metadata]);
  const operations = buildGoOperations([metadata]);
  const command = buildCobraCommand(metadata);
  assertGofmt(runners);
  assertGofmt(operations);
  assertGofmt(command);

  // "" is a value of note and of mode, and 0 of offset, shift and below (which refuses it by its maximum).
  for (const [field, name] of [["Note", "note"], ["Mode", "mode"]]) {
    assert.match(operations, new RegExp(`^\\t${field} +\\*string$`, "m"), operations);
    assert.ok(operations.includes(`\tif opts.${field} != nil {\n\t\tquery.Set("${name}", *opts.${field})\n\t}\n`), operations);
    assert.ok(runners.includes(`\t${name}, err := optionalStringPointerFlag(cmd, "${name}")\n`), runners);
  }
  assert.ok(operations.includes('\tif opts.Mode != nil {\n\t\tswitch *opts.Mode {\n\t\tcase "", "strict":\n\t\tdefault:\n\t\t\treturn nil, fmt.Errorf("invalid mode")\n\t\t}\n\t}\n'), operations);
  assert.ok(runners.includes('\tif cmd.Flags().Changed("mode") {\n\t\tswitch *mode {\n\t\tcase "", "strict":\n'), runners);
  for (const [field, name, bounds] of [["Offset", "offset", ", 0, 100"], ["Shift", "shift", ""], ["Below", "below", ""]]) {
    assert.match(operations, new RegExp(`^\\t${field} +\\*int$`, "m"), operations);
    assert.ok(operations.includes(`\tif opts.${field} != nil {\n\t\tquery.Set("${name}", fmt.Sprintf("%d", *opts.${field}))\n\t}\n`), operations);
    assert.ok(runners.includes(`\t${name}, err := optionalIntPointerFlag(cmd, "${name}"${bounds})\n`), runners);
  }
  assert.ok(operations.includes("\tif opts.Offset != nil && *opts.Offset < 0 {\n"), operations);
  assert.ok(operations.includes("\tif opts.Offset != nil && *opts.Offset > 100 {\n"), operations);
  assert.ok(operations.includes("\tif opts.Below != nil && *opts.Below > -1 {\n"), operations);

  // The root command refuses an empty value of a string flag unless the flag says "" is a value.
  for (const flag of ["note", "mode", "term"]) {
    assert.ok(command.includes(`\t_ = cmd.Flags().SetAnnotation("${flag}", plakydx.EmptyValueAllowed, []string{"true"})\n`), command);
  }
  for (const flag of ["kind", "widget-key", "offset", "page"]) assert.ok(!command.includes(`SetAnnotation("${flag}"`), command);

  // The enum of kind refuses "" and the minimum of page refuses 0, so the
  // zero value of each is free to mean "not given", and the runner refuses it
  // when the flag was given.
  assert.match(operations, /^\tKind +string$/m);
  assert.match(operations, /^\tPage +int$/m);
  assert.ok(operations.includes('\tif opts.Kind != "" {\n\t\tquery.Set("kind", opts.Kind)\n\t}\n'));
  assert.ok(operations.includes('\tif opts.Page != 0 {\n\t\tquery.Set("page", fmt.Sprintf("%d", opts.Page))\n\t}\n'));
  assert.ok(runners.includes('\tif cmd.Flags().Changed("kind") {\n\t\tswitch kind {\n\t\tcase "a", "b":\n'), runners);
  assert.ok(runners.includes('\tpage, err := optionalIntFlag(cmd, "page", 1, 10)\n'), runners);

  // No tracked operation has an optional parameter whose schema admits "" or 0: nothing drifts.
  const tracked = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8")).operations;
  assert.doesNotMatch(buildGoOperations(tracked), /^\t\w+ +\*(?:string|int)$/m);
  assert.doesNotMatch(buildGoRunners(tracked), /PointerFlag/);
  for (const entry of tracked) assert.ok(!buildCobraCommand(entry).includes("EmptyValueAllowed"), entry.operationId);
});

test("the shared normalization refuses a parameter serialization neither generator emits", () => {
  const widgets = (overrides, location = "query") => operation({
    operationId: "listWidgets",
    // The raw MCP generator reads these two beside what the CLI generator reads.
    mcpName: "plaky_list_widgets",
    destructiveHint: false,
    path: location === "path" ? "/v1/widgets/{value}" : "/v1/widgets",
    parameters: [{ ...parameter("value", location, location === "path" ? { type: "string" } : { type: "array", items: { type: "string" } }, location === "path", "A value."), ...overrides }],
  });
  const builders = { describeOperation, ...cliBuilders, buildRawToolModule };

  // Both generators write a query parameter in the form style, repeated or comma-joined, and a path parameter as one segment.
  for (const [overrides, location] of [
    [{ style: "form", explode: true }], [{ style: "form", explode: false }], [{ style: undefined, explode: undefined }], [{ style: undefined, explode: false }],
    [{ style: "simple", explode: false }, "path"], [{ style: "simple", explode: true }, "path"], [{ style: undefined, explode: undefined }, "path"],
  ]) {
    for (const [name, build] of Object.entries(builders)) assert.doesNotThrow(() => build(widgets(overrides, location)), `${name} ${JSON.stringify(overrides)} ${location ?? "query"}`);
  }
  for (const [overrides, reason, location] of [
    [{ style: "pipeDelimited", explode: false }, "listWidgets: query parameter value has style pipeDelimited; the generators emit only form"],
    [{ style: "spaceDelimited", explode: false }, "listWidgets: query parameter value has style spaceDelimited; the generators emit only form"],
    [{ style: "deepObject", explode: true }, "listWidgets: query parameter value has style deepObject; the generators emit only form"],
    [{ style: "simple", explode: false }, "listWidgets: query parameter value has style simple; the generators emit only form"],
    [{ style: "form", explode: "false" }, "listWidgets: query parameter value has an explode that is not a boolean"],
    [{ style: "form", explode: 0 }, "listWidgets: query parameter value has an explode that is not a boolean"],
    [{ style: "matrix", explode: false }, "listWidgets: path parameter value has style matrix; the generators emit only simple", "path"],
    [{ style: "label", explode: false }, "listWidgets: path parameter value has style label; the generators emit only simple", "path"],
    [{ style: "form", explode: false }, "listWidgets: path parameter value has style form; the generators emit only simple", "path"],
    [{ in: "header", style: "simple", explode: false }, "listWidgets: parameter value is in header; the generators emit only path and query parameters"],
    [{ in: "cookie", style: "form", explode: true }, "listWidgets: parameter value is in cookie; the generators emit only path and query parameters"],
  ]) {
    for (const [name, build] of Object.entries(builders)) {
      assert.throws(() => build(widgets(overrides, location)), (error) => error.message === reason, `${name} ${JSON.stringify(overrides)} ${location ?? "query"}`);
    }
  }

  // A pagination input is a query parameter like any other.
  const paged = operation({ operationId: "listWidgets", pagination: { inputs: [{ ...parameter("page", "query", { type: "integer" }, false, "Page."), style: "pipeDelimited" }] } });
  assert.throws(() => describeOperation(paged), /^Error: listWidgets: query parameter page has style pipeDelimited/);

  // The tracked metadata states only what is emitted.
  const tracked = JSON.parse(readFileSync(join(root, "openapi/plaky115-operation-metadata.json"), "utf8")).operations;
  for (const entry of tracked) assert.doesNotThrow(() => describeOperation(entry), entry.operationId);
});

function assertGofmt(source) {
  const result = spawnSync("gofmt", { input: source, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, source, "generated Go must already be gofmt formatted");
}

function operation(overrides = {}) {
  const operationId = overrides.operationId ?? "getWidget";
  return {
    operationId,
    method: "GET",
    path: "/v1/widgets",
    parameters: [],
    query: [],
    pagination: null,
    request: { kind: "none", required: false },
    success: { status: 200, kind: "json-object", mediaType: "application/json" },
    mcpName: `plaky_${operationId}`,
    mcpTitle: operationId,
    summary: `${operationId} fixture`,
    description: `${operationId} fixture description.`,
    scopes: ["read"],
    readOnly: true,
    destructive: false,
    idempotent: true,
    openWorld: true,
    confirmation: "none",
    compactKind: "raw",
    sensitiveOutput: false,
    list: false,
    mutation: false,
    bodyRequired: false,
    ...overrides,
  };
}

function parameter(name, location, schema, required, description, explode = true) {
  return { name, in: location, required, description, schema, style: location === "path" ? "simple" : "form", explode };
}
