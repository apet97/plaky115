# Plaky115 Surfaces

The toolkit ships three independent surfaces with a shared OpenAPI-backed
contract of 18 GETs and 17 writes.

## Architecture

```
                     openapi/plaky115-dx.openapi.yaml
                                    |
                                    v
                    openapi/plaky115-operation-metadata.json
                                    |
       +----------------------------+----------------------------+
       |                            |                            |
       v                            v                            v
   TS SDK                       Go CLI                       MCP Server
       |                            |                            |
   src/generated/types.ts      cli/internal/plakysdk/        mcp-server/src/runtime/
   (openapi-typescript)        operations.go (generated)     docs-index.ts (generated)
       |                            |                            |
   src/client/*                cli/internal/cli/raw/         mcp-server/src/tools/raw/
   src/runtime/*               *.go (generated)              *.ts (generated)
   (hand-written)                   |                            |
                                    v                            v
                              cli/internal/cli/*.go         mcp-server/src/tools/curated/
                              cli/internal/plakydx/         (curated workflows)
                              (curated workflows)
```

## Layers

1. **Generated schema types** - produced by `openapi-typescript` from the overlay. These are pure TypeScript types and have zero runtime weight.
2. **Generated raw CLI and MCP surfaces** - one Go raw command/helper and one MCP raw tool per OpenAPI operation. These are deterministic outputs from local scripts.
3. **Hand-written SDK and curated surfaces** - resource-oriented `PlakyClient`, curated cobra commands, and curated MCP tools. This layer owns pagination iterators, retries, timeouts, cancellation, idempotency, typed errors, rate-limit budget, interceptors, mutation planning, and workflow composition.

## SDK Boundary

The TypeScript SDK generates schema types only. It does not expose generated
operation modules as a user-facing SDK surface.

Use:

```ts
import { PlakyClient } from "plaky115";

const client = new PlakyClient({ apiKey: process.env.PLAKY115_API_KEY! });
const spaces = await client.spaces.list();
```

For low-level calls, use:

```ts
const response = await client.requestWithResponse({
  method: "GET",
  path: "/v1/public/spaces",
});
```

| Operation | SDK item method | Curated CLI command | MCP workflow |
| --- | --- | --- | --- |
| `moveItemToGroup` | `items.moveToGroup` | `items-move-to-group` | `items.moveToGroup` |
| `getSubscriptions` | `items.getSubscriptions` | `items-get-subscriptions` | `items.getSubscriptions` |
| `overrideSubscriptions` | `items.overrideSubscriptions` | `items-override-subscriptions` | `items.overrideSubscriptions` |

## How Each Surface Describes Itself

| Question | SDK | CLI | MCP |
| --- | --- | --- | --- |
| What can it do? | resource types | `commands` | `tools/list`, `plaky_search_docs` |
| What does one operation take and change? | method types | `commands <command>` | input schema, annotations |
| What does a field of this board accept? | `describeFields` | `fields-list` | `boards.describe` |
| How is it used well? | [SDK guide](../sdk/README.md) | `skill` | two bundled skills |
| Does the key work? | `users.me` | `doctor --check` | `plaky_get_current_user` |

The command list is derived from the command tree and from the operations the
generated Go client can send. A test runs every command against a recorder and
compares what it sends with what it states
(`cli/internal/cli/manifest_test.go`).

## Surface Status

Run `npm run status:surfaces` to print the current state of each surface. Pass
`--strict` to treat any `legacy` surface as drift. The SDK status should report
`schema-types-only` for operations.

## MCP Result Shape

MCP has 6 curated tools, 35 raw tools and read-only `plaky://docs/*` resources.
Ordinary results return redacted JSON text and a compact object in
`structuredContent`. Exports return a text summary and the chunk in `structuredContent`.
Known Plaky API failures are tool errors (`isError: true`) with structured
details such as status, request ID, code, and retry-after values. An API error
also carries the Plaky `errorLabel` as `label` and, for a validation failure,
up to eight `violations` (`fieldName` and `message`, redacted and
length-bounded) so the caller can tell which field to fix. A curated bulk
workflow that a Plaky API error stopped carries the same `status`, `code`,
`label` and `violations` beside its receipts
(`mcp-server/test/workflow-api-errors.test.mjs`). Raw delete
tools return `{ "ok": true }` receipts.

Results are redacted as decoded data before they are serialized. The property
names and enum values the server itself writes in a result, such as `receipts`
and `completed`, are left as they are in their own position, so a configured
key that equals one of them cannot rename or blank them
(`mcp-server/test/redaction.test.mjs`).

The server refuses to start with a mode and scope selection that mounts no
tool (`mcp-server/test/tool-selection.test.mjs`).

`includeRaw: true` adds the original API payload as `raw` on `plaky_find`,
`plaky_workspace_context` and the 22 raw tools whose result is compacted. A
payload over 128 KiB is replaced by `rawOmitted: true`. This is how a
generated-mode client reads item field values, board field definitions and
comment reactions. A curated client reads the first two with `items.get` and
`boards.describe`.

## Why These Layers

- **Generated schema types** keep the SDK aligned with the API contract without making callers use path strings or OpenAPI response unions.
- **Generated raw CLI and MCP surfaces** keep operational tools mechanically aligned with the API.
- **Hand-written SDK resources** are what application developers touch: stable names, typed errors, retries, pagination, request metadata, and per-request overrides.

Generated files carry an `AUTO-GENERATED` header. Hand-written files live next
to generated surfaces, never inside them.
