# Public compatibility inventory

| Surface | Public contract | Behavior |
| --- | --- | --- |
| SDK | `import { PlakyClient } from "plaky115"` and `client.requestWithResponse()` | Resource methods and low-level requests with response metadata remain available. |
| SDK | `plaky115/runtime/http.js` | Public transport subpath. Generated SDK output exposes schema types only. Interceptors cannot change origin or HTTP method, and undocumented 2xx write statuses throw `PlakyUnexpectedStatusError`. |
| SDK | `searchItems()` | Deprecated bridge that returns the matched array. Use `searchItemsDetailed()` for scan counts, completeness and continuation. |
| SDK | `exportItems()` and `workspaceMap()` | Materializing helpers fail explicitly at their limits. Chunk readers resume with a page/index cursor (and `csvSchema` for CSV). |
| CLI | Existing curated names, including `items-export`, and one raw command per operation | Raw JSON writes require `--body`. Raw deletes and other destructive raw operations require `--confirm`. `items-bulk-update` exits nonzero when an entry is not completed, where 1.x exited `0`, and its rows state `completed`, `failed`, `ambiguous`, `unattempted` or `dry-run`. Windows `install.ps1` requires PowerShell `7.2+`. |
| CLI | `--api-key` | Deprecated argv flag. It stays in 2.0.0 and will be removed in a later major release. Prefer `PLAKY115_API_KEY` or `--api-key-stdin`. |
| MCP | Six curated tools and 35 raw tools | All 41 tools are available in `--mode all` with read, write and destructive scopes. The default is curated with read scope. |

## Migrating MCP clients to v2

The server uses `@modelcontextprotocol/server@2.4.0`, protocol revision
`2026-07-28` and native Zod 4 schemas. The v2 library version is independent
of the npm version of `plaky115-mcp`.

- Replace the removed `plaky_execute_workflow` with `plaky_execute_read_workflow`
  for reads or `plaky_execute_mutation_workflow` for writes. Keep the
  `workflowId` and `input`. Mutation execution defaults to a preview and
  requires explicit `dryRun: false` to write.
- Read `plaky_workspace_context` results from `structuredContent.data`.
  The duplicate `plaky_workspace_context.value` alias was removed.
  Check `complete` and `truncated` for completeness.
- `plaky_search_docs`, `plaky_find`, and `plaky_plan_mutation` retain their names.
  Read-only `plaky://docs/*` resources expose bundled documentation. Start at
  `plaky://docs/index`.
