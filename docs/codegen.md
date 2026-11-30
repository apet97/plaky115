# Codegen

The toolkit uses in-repo deterministic generators. The TypeScript SDK generates
schema types only. Node runs the generators and both package builds use
TypeScript 7.0.2. The SDK runtime and resource API are hand-written.

TypeScript schema generation reads `openapi/plaky115-dx.openapi.yaml` directly.
CLI, MCP, and docs-index generators read
`openapi/plaky115-operation-metadata.json`, which is Ruby-generated from the
accepted contract plus overlay. Metadata records typed
path/query parameters, explicit request and success shapes, confirmation,
compaction, scopes, and sensitive-output handling. Generators must consume those
fields instead of inferring wire behavior from methods or path text. Running
`npm run generate:all` twice should produce zero diff, as checked by
`scripts/test-codegen-determinism.mjs`.

## Metadata and validation rules

`scripts/generate-operation-metadata.rb` fails closed on overlay annotations
that disagree with the HTTP method, so a mislabelled operation cannot reach a
generated surface:

- `readOnlyHint` is true exactly for `GET` operations.
- A read-only operation has exactly the `read` scope. A mutation has the
  `write` scope and never the `read` scope.
- `destructiveHint` and the `destructive` scope are two facts. The hint is the
  MCP annotation: `false` promises that a tool "performs only additive
  updates", so it is `false` for the four creates and `true` for every write
  that overwrites, moves, archives or deletes. The scope is the narrower class
  that an operator must mount explicitly and that the raw CLI guards with
  `--confirm`.
- The `destructive` scope and `x-plaky115-confirmation: destructive` are
  declared together, and the scope requires `destructiveHint`. The hint alone
  requires neither.
- A `DELETE` carries the hint and the scope. A read-only operation has
  `destructiveHint: false`.

Metadata records them as `destructiveHint` (the annotation) and `destructive`
(the scope and confirmation class). The MCP generator reads only
`destructiveHint` for the annotation and fails on an operation that does not
state it.

`idempotentHint` is evidence, not a property of the HTTP method, so the
generator copies the overlay value and derives nothing. The rule for a write
is: `true` only where a live repeat with identical arguments was observed
either to leave the read-back as the first call left it, or to be refused
because the resource was already deleted or archived. A `PUT` or `PATCH` whose
repeat moved a timestamp or a ranking is `false`; each carries a dated comment
in the overlay and a sentence in the operation description. The creates and
the upload are `false` because each call adds a record. The two tests that list the non-idempotent operations by name,
`scripts/test-operation-metadata-v2.rb` and
`mcp-server/test/raw-tools.test.mjs`, hold the rule; the observations are in
[Repeating a write](api-behavior.md#repeating-a-write). Do not set the hint to
`true` for a new write before such a repeat has been observed.

The generator also rejects an extension it does not know, so a misspelt key
stops generation instead of dropping its descriptor. An operation may carry
only `x-plaky115-compact-kind`, `-confirmation`, `-file-name-properties`,
`-filename-policy`, `-mcp`, `-pagination`, `-request-media-type`,
`-sensitive-output`, `-success-status` and `-usage-example`. The four that are
objects with fixed members (`-mcp`, `-pagination`, `-filename-policy`,
`-usage-example`) may carry only those members. Any other node of the document
may carry only the two schema extensions, `x-plaky115-evidence` and
`x-plaky115-unknown-attribute-type`. To add an extension, add it to
`OPERATION_EXTENSIONS` or `SCHEMA_EXTENSIONS` in the generator together with
the code that reads it. (`scripts/test-operation-metadata-v2.rb`)

A request body may use only the keywords in `BODY_KEYS`, in its properties, in
the elements of an array and in a schema under `additionalProperties`, at every
depth. An int64 property of the body whose name does not end in `Id`, and an
int64 anywhere but there and in an array property of the body, stops generation,
because no surface would check it. The surfaces check a required string, IDs, arrays of IDs and file names, and leave
the rest of a body to the API. Composition (`allOf`, `anyOf`, `oneOf`, `not`),
`additionalProperties: false`, a list of types, a boolean schema, or a range on
an ID stops generation, because it could hide an ID, a required property or a
value the contract excludes. (`scripts/test-operation-metadata-v2.rb`)

`scripts/lib/operation-metadata.mjs`, the loader the MCP, CLI and docs-index
generators read the metadata through, holds the same method-bound rules when
it reads the file: known distinct scopes, `readOnly` exactly for `GET`,
`mutation` the opposite of `readOnly`, the read scope alone on a read and the
write scope without it on a mutation, no `destructiveHint` on a read, the
destructive scope on every `DELETE`, and `destructiveHint`, `destructive` and
`confirmation: destructive` exactly with that scope. It also requires the file
to hold exactly the operations listed in
`openapi/plaky115-expected-operations.json`, by `operationId`, method and
path. A hand-edited or stale metadata file therefore cannot produce a tool
without its scope or a raw CLI command without `--confirm`.
(`scripts/test-operation-metadata-loader.mjs`)

Each operation has one `description` in the overlay, and metadata copies it
with whitespace collapsed. It is the MCP raw tool description and part of the
operation's docs-index entry, so it carries the safety facts a caller needs
before a write, such as a cascade or a value that clears data. Keep it to a
few short sentences because every MCP client loads it. The generator rejects
`x-plaky115-mcp.description` and a missing description, so a second copy
cannot drift. Raw CLI help shows the `summary` as its
short line and the `description` as its long text.

The MCP generator adds an optional `includeRaw` argument, and one sentence
about it to the tool description, to every raw tool whose result is compacted:
a non-void success, `sensitiveOutput: false` and a `compactKind` other than
`raw`. A list tool's description also says to retry with a smaller `pageSize`
when `rawOmitted` is returned. The generator fails when an API parameter is
itself named `includeRaw`. Inside a generated mutation handler the flag reaches
only the options of the final `ctx.respond` call; the `attempt.mutate` block is
the same with or without it.

The MCP generator wraps every JSON `body` schema in `exactJson`
(`mcp-server/src/runtime/exact-json.ts`). It is a `z.preprocess` step, so it
reads the caller's own value before the schema copies it, and it leaves the
published input schema as the wrapped schema states it. The step refuses an
own `__proto__` key and an integer outside the safe range at any depth; see
[Field values](api-behavior.md#field-values). The curated workflow tools run
the same check on their `input` in
`mcp-server/src/tools/curated/workflow-schemas.ts`. A raw tool with a JSON body
that is not wrapped fails `scripts/test-codegen-mcp-v2.mjs`.

A generated response validator checks the properties the tool depends on: the
required ones, and the created ID where the operation creates a record. An
optional array property is emitted as `z.array(z.unknown()).nullish()`, so
`null` passes where absence does and a completed write is not reported as
ambiguous over a property its receipt does not use. The validator stays inside
the `attempt.mutate` block.

A parameter documented as `format: int32` gets the `int32` range as explicit
`minimum` and `maximum` in metadata wherever its schema states no narrower
bound. The generators enforce explicit bounds only and do not interpret
formats.

The Go generator validates string enums, array item enums and `uniqueItems`
before dispatch, matching the Zod schemas of the MCP raw tools. A
comma-serialized array value is split before its entries are checked, so
`--expand space,board` and two `--expand` flags behave the same.

Neither generator emits code for metadata it does not understand.
`requestDescriptorKeys` in `scripts/lib/codegen-common.mjs` lists every key an
operation's `request` object may carry and says, for the CLI and for MCP,
whether the generated code enforces it or ignores it and why. Both generators
check each operation against that list before they write anything, so a
descriptor added for one surface cannot reach the other unenforced, and an
ignored key whose value the generated code assumes (`mediaType`, `rootKind`,
`allowEmptyObject`) stops generation when the metadata states another value.
The CLI generator also stops on a path or query parameter keyword the
generated Go would not apply in full, such as `pattern`, `maxLength`,
`multipleOf`, an exclusive bound or an array `maxItems`, and it enforces a
required query parameter. The shared normalization stops both generators on a
parameter outside the path and the query, on a `style` other than the one
emitted for its location, and on an `explode` that is not a boolean.
(`scripts/test-codegen-cli-v2.mjs`, `scripts/test-codegen-mcp-v2.mjs`)

## Pipeline

```
api-1.yaml (upstream)
    |
    +-- ruby scripts/apply-overlay.rb  (overlays/plaky115-dx.overlay.yaml)
    v
openapi/plaky115-dx.openapi.yaml
    |
    +-- openapi-typescript      -> sdk/src/generated/types.ts
    |
    +-- ruby scripts/generate-operation-metadata.rb
    v
openapi/plaky115-operation-metadata.json
    |
    +-- generate-mcp.mjs        -> mcp-server/src/tools/raw/*.ts + index.ts
    +-- generate-cli.mjs        -> cli/internal/cli/raw/*.go + raw.go
    |                            -> cli/internal/plakysdk/operations.go
    |                            -> cli/internal/plakydx/runners_generated.go
    +-- generate-docs-index.mjs -> mcp-server/src/runtime/docs-index.ts
```

`scripts/postgen-dx.mjs` runs last, after the four generators above, in both
in-place and isolated generation. Unlike them, it does not derive from the
spec: it reads both `package.json` files directly and normalizes their
`description`, `license`, `repository`, and `exports` map from a hardcoded
list of public SDK runtime modules.

## Scripts

- `scripts/generate-types.mjs` - runs `openapi-typescript` against the dx overlay and prepends an `AUTO-GENERATED` header.
- `scripts/generate-mcp.mjs` - one MCP raw tool definition per operation, scope/annotation-aware. `index.ts` exports `rawTools[]`.
- `scripts/generate-cli.mjs` - one Cobra command, Go client method/options type,
  and flag-to-client runner per operation, plus `raw.go` registering them all.
  All three outputs use the same validated transport descriptor. Hand-written
  helpers parse JSON, open streaming multipart input, enforce confirmation, and
  emit result receipts.
- `scripts/generate-docs-index.mjs` - corpus of operation, workflow, and guide entries used by `plaky_search_docs` and read-only `plaky://docs/*` resources.
- `scripts/apply-overlay.rb` - applies the DX overlay using Ruby standard library YAML support.
- `scripts/lint-openapi.rb` - validates local OpenAPI files without external CLI dependencies.
- `scripts/generate-all.mjs` - runs overlay apply, lint, OpenAPI tests, metadata generate/test, every codegen step, `postgen-dx.mjs`, then `test:surfaces`.
- `scripts/postgen-dx.mjs` - normalizes both `package.json` files' description, license, repository, and exports map; the final `generate-all.mjs` step.

## SDK Resource API

`sdk/src/client/` and `sdk/src/runtime/` are hand-written. They call the Plaky
HTTP API through one transport core that owns:

- API key providers
- custom fetch injection
- custom headers
- retries and `Retry-After`
- timeouts and cancellation
- typed errors
- response metadata through `requestWithResponse()`
- pagination helpers

The low-level SDK escape hatch is:

```ts
const response = await client.requestWithResponse({
  method: "GET",
  path: "/v1/public/spaces",
});
```

## Adding a New Operation

1. Run `npm run contract:fetch-candidate` and
   `npm run contract:diff-candidate`. Review source identity, hashes, operation
   inventory, semantic drift, and rendered official documentation. Accept only
   with `npm run contract:accept-candidate -- --yes`, then run
   `npm run contract:manifest:check`; normal verification never fetches or
   accepts a contract.
2. Add explicit toolkit semantics to `overlays/plaky115-dx.overlay.yaml`:
   `operationId`, one `description`, complete `x-plaky115-mcp` annotations,
   `x-plaky115-confirmation`, `x-plaky115-compact-kind`, and
   `x-plaky115-sensitive-output`. Add `x-plaky115-pagination` for paged results;
   use request-media or success-status selectors only when the contract is
   otherwise ambiguous.
3. Run `npm run overlay:apply` and `npm run lint:openapi`.
4. Run `npm run metadata:generate` and `npm run metadata:test`.
5. Run `npm run generate:all`.
6. Add or update the hand-written SDK resource method in `sdk/src/client/<resource>.ts`.
7. Add a curated CLI command in the matching resource file under
   `cli/internal/cli/`; keep only cross-resource helpers in
   `curated_helpers.go`.
8. Add a curated MCP workflow in `mcp-server/src/tools/curated/` if it is agent-useful.
9. Add focused SDK, MCP, and CLI tests for the changed surface.

## Determinism

Every generator is idempotent. CI and local verification enforce this through
`npm run generated:drift` and `npm run codegen:test`. `generated:drift` covers
both `package.json` files, but that coverage compares `postgen-dx.mjs`'s
output against the same file it read — it does not independently verify that
every top-level module under `sdk/src/runtime/` (the always-private
`internal/` subdirectory is out of scope) is a deliberate include-or-exclude
decision. `scripts/audit-package-artifacts.mjs` (`npm run artifacts:audit`)
closes that gap: it fails if a runtime module is neither exported in the
committed `sdk/package.json` nor in its documented private allowlist.

## Hand-Edited Files

Generated files carry `// AUTO-GENERATED` headers and are recreated on demand.
The hand-written layer is in separate files:

- `sdk/src/client/`
- `sdk/src/runtime/`
- `mcp-server/src/server/`
- `mcp-server/src/tools/curated/`
- `cli/internal/cli/` except `raw/`
- `cli/internal/plakydx/` except `runners_generated.go`
