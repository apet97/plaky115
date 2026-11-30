import { spawnSync } from "node:child_process";
import { assertRequestDescriptorKeys, describeOperation } from "./codegen-common.mjs";

// The header is sent as given. Plaky created two comments from two requests
// with one key on 2026-11-29, so the help must not promise deduplication.
const idempotencyKeyHelp = "Forwarded as the Idempotency-Key header. Printable ASCII only (U+0020 to U+007E). Plaky was observed not to deduplicate on it (2026-11-29). The CLI never retries a write.";

// Every CLI output is generated from an operation that passed through here, so
// a request descriptor key this generator does not classify stops all of them.
function describeForCli(op) {
  assertRequestDescriptorKeys(op, "cli");
  const descriptor = describeOperation(op);
  for (const parameter of [...descriptor.pathParameters, ...descriptor.queryParameters]) assertParameter(op, parameter);
  return descriptor;
}

// The parameter keys the generated Go reads, and per type the schema keywords
// it applies in full. Raw MCP builds a Zod rule from more keywords than these
// (pattern, lengths, exclusive bounds, multipleOf, item counts, an enum that
// is not a list of strings, bounds on a number), so a keyword the Go code
// would drop stops generation, as goBodySchema does for a request body.
const parameterKeys = new Set(["name", "in", "required", "description", "schema", "style", "explode"]);
// Neither generator sends a default: the API applies it when the parameter is absent.
const ignoredSchemaKeywords = ["default"];

function enforcedSchemaKeywords(parameter) {
  const { schema } = parameter;
  if (parameter.in === "path") return schema.type === "integer" ? ["format"] : [];
  switch (schema.type) {
    case "string": return ["enum"];
    case "integer": return schema.format === "int64" ? ["format"] : ["format", "minimum", "maximum"];
    // The uniqueness check compares flag values, which a comma-joined array has not split.
    case "array": return parameter.explode === false ? ["items"] : ["items", "uniqueItems"];
    default: return [];
  }
}

function assertParameter(op, parameter) {
  const fail = (reason) => {
    throw new Error(`${op.operationId}: ${parameter.in} parameter ${parameter.name} ${reason}`);
  };
  const unenforced = (what) => fail(`${what}, which the generated Go does not enforce; implement it in scripts/lib/codegen-cli.mjs before generating`);
  const stringList = (values) => Array.isArray(values) && values.length > 0 && new Set(values).size === values.length
    && values.every((value) => typeof value === "string");
  for (const key of Object.keys(parameter)) {
    if (!parameterKeys.has(key)) unenforced(`has the key ${key}`);
  }
  const schema = parameter.schema ?? {};
  const allowed = new Set(["type", ...enforcedSchemaKeywords(parameter), ...ignoredSchemaKeywords]);
  for (const key of Object.keys(schema)) {
    if (!allowed.has(key)) unenforced(`uses the schema keyword ${key}`);
  }
  if (parameter.in === "path") {
    if (schema.type !== "string" && !isInt64(parameter)) fail("is neither a string nor an int64");
    if (parameter.required !== true) fail("is not required");
    return;
  }
  if (schema.type === "integer" && !["int32", "int64", undefined].includes(schema.format)) fail(`has the integer format ${schema.format}`);
  for (const bound of ["minimum", "maximum"]) {
    if (schema[bound] !== undefined && !Number.isSafeInteger(schema[bound])) fail(`has a ${bound} that is not an integer`);
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") fail("has a uniqueItems that is not a boolean");
  if (schema.type === "array") {
    for (const key of Object.keys(schema.items ?? {})) {
      if (key !== "type" && key !== "enum") unenforced(`uses the items keyword ${key}`);
    }
  }
  const values = schema.enum ?? schema.items?.enum;
  if (values !== undefined && !stringList(values)) fail("has an enum that is not a list of distinct strings");
}

export function buildCobraCommand(op) {
  const descriptor = describeForCli(op);
  const { pathParameters, queryParameters } = descriptor;
  // The raw MCP tool description is the same text; neither surface may ship
  // an operation without it.
  if (typeof op.description !== "string" || op.description.trim() === "") {
    throw new Error(`${op.operationId}: description must be a non-empty string`);
  }
  const useSlug = goSlug(op.operationId);
  const fnName = `new${cap(op.operationId)}Cmd`;
  const lines = [];
  lines.push(`// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=${op.operationId}`);
  lines.push(`package raw`);
  lines.push(``);
  lines.push(`import (`);
  lines.push(`\t"github.com/apet97/plaky115-cli/internal/plakydx"`);
  lines.push(`\t"github.com/spf13/cobra"`);
  lines.push(`)`);
  lines.push(``);
  lines.push(`func ${fnName}(getClient ClientFactory) *cobra.Command {`);
  lines.push(`\tcmd := &cobra.Command{`);
  lines.push(`\t\tUse:   ${JSON.stringify(useSlug)},`);
  lines.push(`\t\tShort: ${JSON.stringify(op.summary ?? op.operationId)},`);
  lines.push(`\t\tLong:  ${JSON.stringify(op.description)},`);
  if (descriptor.requestKind === "json") {
    lines.push(`\t\tAnnotations: map[string]string{"plaky115.stdin-consumer": "body"},`);
  } else if (descriptor.requestKind === "multipart") {
    lines.push(`\t\tAnnotations: map[string]string{"plaky115.stdin-consumer": "file"},`);
  }
  lines.push(`\t\tArgs:  cobra.NoArgs,`);
  lines.push(`\t\tRunE: func(cmd *cobra.Command, args []string) error {`);
	lines.push(`\t\t\tctx := cmd.Context()`);
	lines.push(`\t\t\treturn plakydx.Run${cap(op.operationId)}(ctx, cmd, getClient)`);
  lines.push(`\t\t},`);
  lines.push(`\t}`);
  for (const parameter of pathParameters) {
    lines.push(`\tcmd.Flags().String(${JSON.stringify(flagFor(parameter.name))}, "", ${JSON.stringify(flagDescription(parameter))})`);
  }
  for (const parameter of queryParameters) {
    lines.push(cobraFlagLine(parameter));
    if (admitsEmptyString(parameter)) {
      lines.push(`\t_ = cmd.Flags().SetAnnotation(${JSON.stringify(flagFor(parameter.name))}, plakydx.EmptyValueAllowed, []string{"true"})`);
    }
  }
  if (descriptor.requestKind === "json") {
    const required = op.request.required ? " (required)" : "";
    lines.push(`\tcmd.Flags().String("body", "", "Request body JSON, @file.json, or @- for stdin${required}")`);
  } else if (descriptor.requestKind === "multipart") {
    lines.push(`\tcmd.Flags().String("file", "", "File to upload; use - for stdin (required)")`);
    lines.push(`\tcmd.Flags().String("filename", "", "Multipart filename; required with --file - and otherwise defaults to the path basename")`);
    lines.push(`\tcmd.Flags().String("content-type", "", "Optional file media type, such as application/pdf")`);
  }
  if (descriptor.acceptsIdempotencyKey) {
    lines.push(`\tcmd.Flags().String("idempotency-key", "", ${JSON.stringify(idempotencyKeyHelp)})`);
  }
  if (op.confirmation === "destructive") {
    lines.push(`\tcmd.Flags().Bool("confirm", false, "Confirm execution of this destructive raw operation")`);
  }
  lines.push(`\treturn cmd`);
  lines.push(`}`);
  lines.push(``);
  return formatGo(lines.join("\n"));
}

export function buildRawRoot(ops) {
  const lines = [];
  lines.push(`// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json`);
  lines.push(`package raw`);
  lines.push(``);
  lines.push(`import (`);
  lines.push(`\t"github.com/apet97/plaky115-cli/internal/plakysdk"`);
  lines.push(`\t"github.com/spf13/cobra"`);
  lines.push(`)`);
  lines.push(``);
  lines.push(`type ClientFactory func(*cobra.Command) (*plakysdk.Client, error)`);
  lines.push(``);
  lines.push(`func NewRawRoot(getClient ClientFactory) *cobra.Command {`);
  // Cobra answers a mistyped subcommand of a group that has no Run function by
  // printing help and exiting 0. A runnable group that takes no positional
  // arguments reports an unknown command; the bare group still prints its help.
  lines.push(`\troot := &cobra.Command{`);
  lines.push(`\t\tUse: "raw",`);
  lines.push(`\t\tShort: "Direct Plaky API operations (one command per OpenAPI operation).",`);
  lines.push(`\t\tArgs: cobra.NoArgs,`);
  lines.push(`\t\tRunE: func(cmd *cobra.Command, _ []string) error { return cmd.Help() },`);
  lines.push(`\t}`);
  for (const op of ops) lines.push(`\troot.AddCommand(new${cap(op.operationId)}Cmd(getClient))`);
  lines.push(`\treturn root`);
  lines.push(`}`);
  lines.push(``);
  return formatGo(lines.join("\n"));
}

export function buildGoOperations(ops) {
  const lines = [];
  lines.push(`// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json`);
  lines.push(`package plakysdk`);
  lines.push(``);
  const descriptors = ops.map((op) => describeForCli(op));
  const queries = descriptors.flatMap(({ queryParameters }) => queryParameters);
  const hasPath = descriptors.some(({ pathParameters }) => pathParameters.length > 0);
  lines.push(`import (`);
  if (ops.length) lines.push(`\t"context"`);
  const validatesPath = descriptors.some(({ pathParameters }) => pathParameters.some(parameter => !isInt64(parameter)));
  const formatsQuery = queries.some(({ schema, required }) => schema.enum || schema.uniqueItems || schema.items?.enum || ["integer", "boolean", "number"].includes(schema.type) || required && schema.type === "array");
  if (validatesPath || formatsQuery) lines.push(`\t"fmt"`);
  if (hasPath || queries.length) lines.push(`\t"net/url"`);
  if (hasPath || queries.some((p) => p.schema.type === "array" && p.explode === false)) lines.push(`\t"strings"`);
  lines.push(`)`);
  lines.push(``);
  for (const op of ops) {
    const descriptor = describeForCli(op);
    const { pathParameters, queryParameters } = descriptor;
    const hasQuery = queryParameters.length > 0;
    const fn = cap(op.operationId);
    const returnType = descriptor.isVoid ? "error" : "(any, error)";
    if (descriptor.requestKind === "json") lines.push(...goBodySchema(op, descriptor), ``);
    for (const name of bodyPropertyDescriptors) {
      if (descriptor.requestKind !== "json" && op.request?.[name] !== undefined) throw new Error(`${op.operationId}: request.${name} needs a JSON object body`);
    }
    lines.push(`func (c *Client) ${fn}(ctx context.Context, opts ${fn}Options) ${returnType} {`);
    for (const parameter of pathParameters.filter(isInt64)) {
      lines.push(`\tif _, err := CanonicalInt64ID(opts.${cap(parameter.name)}); err != nil {`);
      lines.push(descriptor.isVoid ? `\t\treturn err` : `\t\treturn nil, err`);
      lines.push(`\t}`);
    }
    for (const parameter of pathParameters.filter(p => !isInt64(p))) {
      const field = `opts.${cap(parameter.name)}`;
      lines.push(`  switch ${field} { case "", ".", "..": ${goErrorReturn(descriptor, `fmt.Errorf("invalid ${parameter.name} path segment")`)} }`);
    }
    for (const parameter of queryParameters) {
      lines.push(...goRequiredQueryLines(op, descriptor, parameter));
      lines.push(...optionValidation(parameter, descriptor));
      lines.push(...goIntegerBoundsLines(op, descriptor, parameter));
    }
    lines.push(`\tpath := ${formatGoPath(op.path, pathParameters.map(({ name }) => name))}`);
    if (hasQuery) {
      lines.push(`\tquery := url.Values{}`);
      for (const parameter of queryParameters) lines.push(...goQueryLines(parameter));
    }
    lines.push(`\treq := Request{Method: ${JSON.stringify(op.method)}, Path: path, ExpectedStatuses: []int{${descriptor.expectedStatuses.join(", ")}}${op.sensitiveOutput ? ", SensitiveOutput: true" : ""}}`);
    if (hasQuery) lines.push(`\treq.Query = query`);
    if (descriptor.requestKind === "json") {
      lines.push(`\tjsonBody, err := ${cap(op.operationId)}Body.Normalize(opts.JSONBody)`);
      lines.push(`\tif err != nil {`);
      lines.push(`\t\t${goErrorReturn(descriptor, "err")}`);
      lines.push(`\t}`);
      lines.push(`\treq.JSONBody = jsonBody`);
    }
    if (descriptor.requestKind === "multipart") lines.push(`\treq.Multipart = opts.Multipart`);
    if (descriptor.acceptsIdempotencyKey) lines.push(`\treq.Idempotency = opts.IdempotencyKey`);
    if (descriptor.isVoid) {
      lines.push(`\treturn c.Do(ctx, req, nil)`);
    } else {
      lines.push(`\tvar out any`);
      lines.push(`\tif err := c.Do(ctx, req, &out); err != nil {`);
      lines.push(`\t\treturn nil, err`);
      lines.push(`\t}`);
      lines.push(`\tif err := ValidateResponseShape(${JSON.stringify(op.operationId)}, ${JSON.stringify(responseKind(descriptor))}, out, ${goStringSlice(descriptor.successRequiredProperties)}, ${descriptor.createdIdPointer === "$.id"}, ${descriptor.sensitiveLink}); err != nil {`);
      lines.push(`\t\treturn nil, err`);
      lines.push(`\t}`);
      if (descriptor.optionalArrayProperties.length) {
        lines.push(`\tif err := ValidateOptionalArrays(${JSON.stringify(op.operationId)}, out${goStringArguments(descriptor.optionalArrayProperties)}); err != nil {`);
        lines.push(`\t\treturn nil, err`);
        lines.push(`\t}`);
      }
      lines.push(`\treturn out, nil`);
    }
    lines.push(`}`);
    lines.push(``);
    lines.push(`type ${fn}Options struct {`);
    for (const parameter of pathParameters) lines.push(`\t${cap(parameter.name)} string`);
    for (const parameter of queryParameters) lines.push(`\t${cap(parameter.name)} ${goOptionType(parameter)}`);
    if (descriptor.requestKind === "json") {
      lines.push(`\tJSONBody any`);
    }
    if (descriptor.requestKind === "multipart") lines.push(`\tMultipart *MultipartFileBody`);
    if (descriptor.acceptsIdempotencyKey) lines.push(`\tIdempotencyKey string`);
    lines.push(`}`);
    lines.push(``);
  }
  return formatGo(lines.join("\n"));
}

export function buildGoRunners(ops) {
  const lines = [];
  lines.push(`// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json`);
  lines.push(`package plakydx`);
  lines.push(``);
  lines.push(`import (`);
  lines.push(`\t"context"`);
  const runnerQueries = ops.flatMap(op => describeForCli(op).queryParameters);
  if (runnerQueries.some((parameter) => needsQueryValidation(parameter) || parameter.required)) lines.push(`\t"fmt"`);
  if (runnerQueries.some(splitsItemEnum)) lines.push(`\t"strings"`);
  lines.push(``);
  lines.push(`\t"github.com/apet97/plaky115-cli/internal/plakysdk"`);
  lines.push(`\t"github.com/spf13/cobra"`);
  lines.push(`)`);
  lines.push(``);
  for (const op of ops) lines.push(...goRunnerLines(op));
  return formatGo(lines.join("\n"));
}

function goRunnerLines(op) {
  const descriptor = describeForCli(op);
  const fn = cap(op.operationId);
  const lines = [];
  lines.push(`func Run${fn}(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {`);
  if (op.confirmation === "destructive") {
    lines.push(`\tif err := confirmationFlag(cmd); err != nil {`);
    lines.push(`\t\treturn err`);
    lines.push(`\t}`);
  }
  for (const parameter of descriptor.pathParameters) {
    lines.push(...runnerFlagRead(parameter, true));
  }
  for (const parameter of descriptor.queryParameters) {
    if (parameter.required) {
      const flag = flagFor(parameter.name);
      lines.push(`\tif !cmd.Flags().Changed(${JSON.stringify(flag)}) {`, `\t\treturn fmt.Errorf(${JSON.stringify(`--${flag} is required`)})`, `\t}`);
    }
    lines.push(...runnerFlagRead(parameter, false));
    if (needsQueryValidation(parameter)) {
      lines.push(`  if cmd.Flags().Changed(${JSON.stringify(flagFor(parameter.name))}) {`);
      lines.push(...queryValidation(parameter, `${isGivenPointer(parameter) ? "*" : ""}${localName(parameter.name)}`));
      lines.push("  }");
    }
  }
  if (descriptor.requestKind === "json") {
    lines.push(`\tjsonBody, err := jsonBodyFlag(cmd, plakysdk.${cap(op.operationId)}Body)`);
    lines.push(`\tif err != nil {`);
    lines.push(`\t\treturn err`);
    lines.push(`\t}`);
  }
  if (descriptor.requestKind === "multipart") {
    lines.push(`\tupload, err := openUploadFlag(cmd)`);
    lines.push(`\tif err != nil {`);
    lines.push(`\t\treturn err`);
    lines.push(`\t}`);
    lines.push(`\tdefer upload.Close()`);
  }
  if (descriptor.acceptsIdempotencyKey) {
    lines.push(`\tidempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")`);
    lines.push(`\tif err != nil {`);
    lines.push(`\t\treturn err`);
    lines.push(`\t}`);
  }
  lines.push(`\tc, err := getClient(cmd)`);
  lines.push(`\tif err != nil {`);
  lines.push(`\t\treturn err`);
  lines.push(`\t}`);
  lines.push(`\topts := plakysdk.${fn}Options{`);
  for (const parameter of descriptor.pathParameters) {
    lines.push(`\t\t${cap(parameter.name)}: ${localName(parameter.name)},`);
  }
  for (const parameter of descriptor.queryParameters) {
    lines.push(`\t\t${cap(parameter.name)}: ${localName(parameter.name)},`);
  }
  if (descriptor.requestKind === "json") lines.push(`\t\tJSONBody: jsonBody,`);
  if (descriptor.requestKind === "multipart") {
    lines.push(`\t\tMultipart: &plakysdk.MultipartFileBody{`);
    lines.push(`\t\t\tReader: upload.Reader,`);
    lines.push(`\t\t\tFileName: upload.FileName,`);
    lines.push(`\t\t\tContentType: upload.ContentType,`);
    lines.push(`\t\t},`);
  }
  if (descriptor.acceptsIdempotencyKey) lines.push(`\t\tIdempotencyKey: idempotencyKey,`);
  lines.push(`\t}`);
  if (descriptor.isVoid) {
    lines.push(`\tif err := c.${fn}(ctx, opts); err != nil {`);
    lines.push(`\t\treturn err`);
    lines.push(`\t}`);
    lines.push(`\treturn emitVoid(cmd)`);
  } else {
    lines.push(`\tout, err := c.${fn}(ctx, opts)`);
    lines.push(`\tif err != nil {`);
    lines.push(`\t\treturn err`);
    lines.push(`\t}`);
    lines.push(`\treturn EmitJSON(cmd, out)`);
  }
  lines.push(`}`);
  lines.push(``);
  return lines;
}

function formatGoPath(path, params) {
  if (params.length === 0) return JSON.stringify(path);
  let expr = JSON.stringify(path);
  for (const p of params) {
    expr = `strings.ReplaceAll(${expr}, "{${p}}", url.PathEscape(opts.${cap(p)}))`;
  }
  return expr;
}

// A query flag the caller gave is sent or refused, never read back as "not
// given". The zero value of an optional string or int32 option stands for
// "not given" only where the schema refuses that value: an enum without "", a
// minimum of at least 1. The runner refuses such a flag given as "" or 0.
// Where the schema admits the zero value the option is a pointer, set when
// the flag was given. A required one is always sent as it is.
function admitsEmptyString({ schema }) {
  return schema.type === "string" && !(schema.enum && !schema.enum.includes(""));
}

function isInt32(parameter) {
  return parameter.schema.type === "integer" && !isInt64(parameter);
}

function isGivenPointer(parameter) {
  if (parameter.required) return false;
  if (parameter.schema.type === "string") return admitsEmptyString(parameter);
  return isInt32(parameter) && !(parameter.schema.minimum >= 1);
}

// The checks of one option in the operation method, after the pointer of an
// option that tells "given" apart has been found set.
function optionValidation(parameter, descriptor) {
  const field = `opts.${cap(parameter.name)}`;
  if (!isGivenPointer(parameter)) return queryValidation(parameter, field, descriptor);
  const lines = queryValidation(parameter, `*${field}`, descriptor, true);
  return lines.length ? [`if ${field} != nil {`, ...lines, "}"] : [];
}

function goRequiredQueryLines(op, descriptor, parameter) {
  if (!parameter.required) return [];
  const field = `opts.${cap(parameter.name)}`;
  const isArray = parameter.schema.type === "array";
  const isPointer = isInt64(parameter) || parameter.schema.type === "number" || parameter.schema.type === "boolean";
  if (!isArray && !isPointer) return [];
  return [
    `\tif ${isArray ? `len(${field}) == 0` : `${field} == nil`} {`,
    `\t\t${goErrorReturn(descriptor, `fmt.Errorf(${JSON.stringify(`${op.operationId}: ${parameter.name} is required`)})`)}`,
    `\t}`,
  ];
}

function goQueryLines(parameter) {
  const field = `opts.${cap(parameter.name)}`;
  const name = JSON.stringify(parameter.name);
  switch (parameter.schema.type) {
    case "string":
      if (parameter.required) return [`\tquery.Set(${name}, ${field})`];
      if (isGivenPointer(parameter)) return [`\tif ${field} != nil {`, `\t\tquery.Set(${name}, *${field})`, `\t}`];
      return [`\tif ${field} != "" {`, `\t\tquery.Set(${name}, ${field})`, `\t}`];
    case "integer":
      if (isInt64(parameter)) return [`\tif ${field} != nil {`, `\t\tquery.Set(${name}, fmt.Sprintf("%d", *${field}))`, `\t}`];
      if (parameter.required) return [`\tquery.Set(${name}, fmt.Sprintf("%d", ${field}))`];
      if (isGivenPointer(parameter)) return [`\tif ${field} != nil {`, `\t\tquery.Set(${name}, fmt.Sprintf("%d", *${field}))`, `\t}`];
      return [`\tif ${field} != 0 {`, `\t\tquery.Set(${name}, fmt.Sprintf("%d", ${field}))`, `\t}`];
    case "number":
      return [`\tif ${field} != nil {`, `\t\tquery.Set(${name}, fmt.Sprintf("%g", *${field}))`, `\t}`];
    case "boolean":
      return [`\tif ${field} != nil {`, `\t\tquery.Set(${name}, fmt.Sprintf("%t", *${field}))`, `\t}`];
    case "array":
      if (parameter.schema.items?.type !== "string") {
        throw new Error(`${parameter.name}: only string-array Go query options are supported`);
      }
      if (parameter.explode === false) {
        return [`\tif len(${field}) > 0 {`, `\t\tquery.Set(${name}, strings.Join(${field}, ","))`, `\t}`];
      }
      return [`\tfor _, value := range ${field} {`, `\t\tquery.Add(${name}, value)`, `\t}`];
    default: throw new Error(`${parameter.name}: unsupported Go query type ${parameter.schema.type}`);
  }
}

function needsQueryValidation({ schema }) {
  return schema.type === "string" && schema.enum || schema.type === "array" && (schema.uniqueItems || schema.items?.enum);
}

// A comma-serialized array arrives as one flag value or several, so each value
// is split before its entries are compared with the documented item enum.
function splitsItemEnum({ schema, explode }) {
  return schema.type === "array" && Array.isArray(schema.items?.enum) && explode === false;
}

// `given` is true where the value is one the caller gave: in the runner under
// Changed, and behind a pointer. Elsewhere "" is the option that was not set.
function queryValidation(parameter, field, descriptor, given = !descriptor) {
  if (!needsQueryValidation(parameter)) return [];
  const errorReturn = message => {
    const error = `fmt.Errorf(${JSON.stringify(message)})`;
    return descriptor ? goErrorReturn(descriptor, error) : `return ${error}`;
  };
  if (parameter.schema.type === "string") {
    const allowed = new Set(parameter.schema.enum);
    if (!given) allowed.add("");
    return [
      `switch ${field} {`, `case ${[...allowed].map(value => JSON.stringify(value)).join(", ")}:`, "default:",
      errorReturn(`invalid ${parameter.name}`), "}",
    ];
  }
  const lines = [];
  if (parameter.schema.uniqueItems) {
    const seen = `seen${cap(parameter.name)}`;
    lines.push(
      `${seen} := map[string]bool{}`, `for _, value := range ${field} {`,
      `if ${seen}[value] {`, errorReturn(`${parameter.name} must contain unique values`), "}",
      `${seen}[value] = true`, "}",
    );
  }
  if (parameter.schema.items?.enum) {
    const allowed = parameter.schema.items.enum.map(value => JSON.stringify(value)).join(", ");
    const check = [`switch entry {`, `case ${allowed}:`, "default:", errorReturn(`invalid ${parameter.name}`), "}"];
    lines.push(`for _, value := range ${field} {`);
    if (splitsItemEnum(parameter)) lines.push(`for _, entry := range strings.Split(value, ",") {`, ...check, "}");
    else lines.push("entry := value", ...check);
    lines.push("}");
  }
  return lines;
}

function goIntegerBoundsLines(op, descriptor, parameter) {
  const bounds = integerBounds(parameter.schema);
  if (!bounds) return [];
  const pointer = isGivenPointer(parameter);
  const field = `${pointer ? "*" : ""}opts.${cap(parameter.name)}`;
  const given = pointer ? `opts.${cap(parameter.name)} != nil && ` : "";
  const lines = [];
  const errorReturn = (message) => `\t\t${goErrorReturn(descriptor, `fmt.Errorf(${JSON.stringify(message)})`)}`;
  if (bounds.minimum !== undefined) {
    lines.push(`\tif ${pointer ? given : parameter.required ? "" : `${field} != 0 && `}${field} < ${goNumberLiteral(bounds.minimum)} {`);
    lines.push(errorReturn(`${op.operationId}: ${parameter.name} must be at least ${bounds.minimum}`));
    lines.push(`\t}`);
  }
  if (bounds.maximum !== undefined) {
    lines.push(`\tif ${given}${field} > ${goNumberLiteral(bounds.maximum)} {`);
    lines.push(errorReturn(`${op.operationId}: ${parameter.name} must be at most ${bounds.maximum}`));
    lines.push(`\t}`);
  }
  return lines;
}

function goOptionType(parameter) {
  switch (parameter.schema.type) {
    case "string": return isGivenPointer(parameter) ? "*string" : "string";
    case "integer": return parameter.schema.format === "int64" ? "*int64" : isGivenPointer(parameter) ? "*int" : "int";
    case "number": return "*float64";
    case "boolean": return "*bool";
    case "array":
      if (parameter.schema.items?.type !== "string") {
        throw new Error(`${parameter.name}: only string-array Go query options are supported`);
      }
      return "[]string";
    default: throw new Error(`${parameter.name}: unsupported Go option type ${parameter.schema.type}`);
  }
}

function runnerFlagRead(parameter, required) {
  const variable = localName(parameter.name);
  const flag = JSON.stringify(flagFor(parameter.name));
  let helper;
  if (required) helper = isInt64(parameter) ? "requiredInt64IDFlag" : "requiredStringFlag";
  else {
    switch (parameter.schema.type) {
      case "string": helper = isGivenPointer(parameter) ? "optionalStringPointerFlag" : "optionalStringFlag"; break;
      case "integer": helper = parameter.schema.format === "int64" ? "optionalInt64Flag" : isGivenPointer(parameter) ? "optionalIntPointerFlag" : "optionalIntFlag"; break;
      case "number": helper = "optionalFloat64Flag"; break;
      case "boolean": helper = "optionalBoolFlag"; break;
      case "array": helper = "optionalStringArrayFlag"; break;
      default: throw new Error(`${parameter.name}: unsupported runner flag type ${parameter.schema.type}`);
    }
  }
  const helperArguments = [`cmd`, flag];
  // The helper takes a minimum, or a minimum and a maximum. A maximum that
  // stands alone is enforced by the operation method.
  if (!required && isInt32(parameter)) {
    const bounds = integerBounds(parameter.schema);
    if (bounds?.minimum !== undefined) {
      helperArguments.push(goNumberLiteral(bounds.minimum));
      if (bounds.maximum !== undefined) helperArguments.push(goNumberLiteral(bounds.maximum));
    }
  }
  return [
    `\t${variable}, err := ${helper}(${helperArguments.join(", ")})`,
    `\tif err != nil {`,
    `\t\treturn err`,
    `\t}`,
  ];
}

function isInt64(parameter) {
  return parameter.schema.type === "integer" && parameter.schema.format === "int64";
}

function responseKind(descriptor) {
  if (descriptor.isPaged) return "paged-object";
  if (descriptor.isArray) return "json-array";
  if (descriptor.isVoid) return "void";
  return "json-object";
}

function integerBounds(schema) {
  if (schema?.type !== "integer" || schema.format === "int64") return null;
  if (schema.minimum === undefined && schema.maximum === undefined) return null;
  return { minimum: schema.minimum, maximum: schema.maximum };
}

function goNumberLiteral(value) {
  return JSON.stringify(value);
}

// The request-body constraints the raw MCP Zod schema enforces, stated for
// BodySchema.Normalize. A keyword Normalize cannot enforce identically stops
// generation instead of being dropped.
function goBodySchema(op, descriptor) {
  const fail = (name, reason) => {
    throw new Error(`${op.operationId}: request body property ${name} ${reason}; extend BodySchema before generating`);
  };
  const idArrays = bodyPropertyList(op, "idArrayProperties");
  const fileNames = bodyPropertyList(op, "fileNameProperties");
  for (const name of idArrays) {
    if (descriptor.bodyTargetIds.includes(name) || op.request.requiredScalarSchemas?.[name]) {
      throw new Error(`${op.operationId}: request.idArrayProperties names ${name}, which is also a target ID or has a scalar schema`);
    }
  }
  for (const name of fileNames) {
    const isRequiredString = descriptor.requestRequiredProperties.includes(name) && !descriptor.bodyTargetIds.includes(name)
      && op.request.requiredScalarSchemas?.[name]?.type === "string";
    if (!isRequiredString) throw new Error(`${op.operationId}: request.fileNameProperties names ${name}, which is not a required string property`);
  }
  const fields = descriptor.requestRequiredProperties.map((name) => {
    const schema = op.request.requiredScalarSchemas?.[name];
    const keywords = Object.keys(schema ?? {}).filter((key) => key !== "type");
    if (descriptor.bodyTargetIds.includes(name)) {
      if (schema && (schema.type !== "integer" || schema.format !== "int64" || keywords.length !== 1)) fail(name, "is an ID with a schema other than a plain int64");
      return `{Name: ${JSON.stringify(name)}, Required: true, Kind: BodyID}`;
    }
    if (idArrays.includes(name)) return `{Name: ${JSON.stringify(name)}, Required: true, Kind: BodyIDArray}`;
    if (!schema) return `{Name: ${JSON.stringify(name)}, Required: true}`;
    if (schema.type !== "string") fail(name, `has unsupported type ${schema.type}`);
    const unsupported = keywords.filter((key) => key !== "minLength" && key !== "maxLength");
    if (unsupported.length) fail(name, `uses unsupported keyword ${unsupported.join(", ")}`);
    if (schema.maxLength === 0) fail(name, "has maxLength 0");
    const bounds = ["minLength", "maxLength"].filter((key) => schema[key] !== undefined && schema[key] !== 0)
      .map((key) => `, ${cap(key)}: ${schema[key]}`).join("");
    // The upload file-name rule applies after the length the schema states.
    const fileName = fileNames.includes(name) ? ", FileName: true" : "";
    return `{Name: ${JSON.stringify(name)}, Required: true, Kind: BodyString${bounds}${fileName}}`;
  });
  for (const name of descriptor.bodyTargetIds) {
    if (!descriptor.requestRequiredProperties.includes(name)) fields.push(`{Name: ${JSON.stringify(name)}, Kind: BodyID}`);
  }
  for (const name of idArrays) {
    if (!descriptor.requestRequiredProperties.includes(name)) fields.push(`{Name: ${JSON.stringify(name)}, Kind: BodyIDArray}`);
  }
  const name = `${cap(op.operationId)}Body`;
  const required = op.request.required === true ? "Required: true" : "";
  const lines = [`// ${name} states the request-body constraints of ${op.operationId}.`];
  if (fields.length === 0) return [...lines, `var ${name} = BodySchema{${required}}`];
  return [
    ...lines,
    `var ${name} = BodySchema{${required ? `${required}, ` : ""}Fields: []BodyField{`,
    ...fields.map((field) => `\t${field},`),
    `}}`,
  ];
}

// The body descriptors BodySchema enforces beyond the required properties and
// their scalar schemas: request.idArrayProperties and request.fileNameProperties.
const bodyPropertyDescriptors = ["idArrayProperties", "fileNameProperties"];

// A descriptor is absent or a non-empty list of distinct property names. Any
// other shape stops generation: the CLI would otherwise send what raw MCP refuses.
function bodyPropertyList(op, descriptorName) {
  const names = op.request[descriptorName];
  if (names === undefined) return [];
  const valid = Array.isArray(names) && names.length > 0 && new Set(names).size === names.length
    && names.every((name) => typeof name === "string" && name !== "");
  if (!valid) throw new Error(`${op.operationId}: request.${descriptorName} must be a non-empty list of distinct property names`);
  return names;
}

function goStringArguments(values) {
  return values.map((value) => `, ${JSON.stringify(value)}`).join("");
}

function goStringSlice(values) {
  return `[]string{${values.map((value) => JSON.stringify(value)).join(", ")}}`;
}

function goErrorReturn(descriptor, expression) {
  return descriptor.isVoid ? `return ${expression}` : `return nil, ${expression}`;
}

function localName(name) {
  const value = name[0].toLowerCase() + name.slice(1);
  const keywords = new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
    "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range",
    "return", "select", "struct", "switch", "type", "var",
  ]);
  return keywords.has(value) ? `${value}Value` : value;
}

function cap(s) { return s[0].toUpperCase() + s.slice(1); }
function flagFor(p) { return p.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase(); }
function goSlug(operationId) { return operationId.replace(/([A-Z])/g, "-$1").toLowerCase().replace(/^-/, ""); }

function cobraFlagLine(parameter) {
  const name = JSON.stringify(flagFor(parameter.name));
  const description = JSON.stringify(flagDescription(parameter));
  const schema = parameter.schema;
  switch (schema.type) {
    case "string": return `\tcmd.Flags().String(${name}, "", ${description})`;
    // pflag's Int and Int64 parse with base detection, so "0x10", "0b1" and
    // "1_0" would be sent as 16, 1 and 10.
    case "integer": return schema.format === "int64"
      ? `\tcmd.Flags().Var(plakydx.DecimalInt64(), ${name}, ${description})`
      : `\tcmd.Flags().Var(plakydx.DecimalInt(), ${name}, ${description})`;
    case "number": return `\tcmd.Flags().Float64(${name}, 0, ${description})`;
    case "boolean": return `\tcmd.Flags().Bool(${name}, false, ${description})`;
    case "array":
      if (schema.items?.type !== "string") throw new Error(`${parameter.name}: only string-array CLI flags are supported`);
      return `\tcmd.Flags().StringArray(${name}, nil, ${description})`;
    default: throw new Error(`${parameter.name}: unsupported CLI flag type ${schema.type}`);
  }
}

function flagDescription(parameter) {
  const fallback = `${parameter.name} ${parameter.in} parameter for this Plaky operation`;
  const values = parameter.schema.enum ?? parameter.schema.items?.enum;
  const allowed = Array.isArray(values) ? ` Allowed values: ${values.join(", ")}.` : "";
  const required = parameter.required ? " (required)" : "";
  return `${collapseWhitespace(parameter.description ?? fallback)}${allowed}${required}`;
}

function collapseWhitespace(value) {
  return value.replace(/\s+/g, " ").trim();
}

function formatGo(source) {
  const result = spawnSync("gofmt", { input: source, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`gofmt failed: ${result.stderr}`);
  return result.stdout;
}
