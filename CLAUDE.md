# Claude Project Context

Read `AGENTS.md` first. It owns the shared architecture, public compatibility,
verification, live-proof, release, and secret-handling contract. This file adds
only Claude-specific orientation and current non-obvious behavior.

## Fast orientation

```bash
git status --short --branch
npm run status:surfaces:strict
node -e 'const p=require("./package.json"); console.log(p.scripts)'
```

Key paths:

- `sdk/src/client/` — hand-written SDK resources and public shapes.
- `sdk/src/runtime/http.ts` — public transport seam.
- `sdk/src/runtime/internal/` — private transport helpers.
- `cli/internal/cli/` — curated CLI; `cli/internal/cli/raw/` is generated.
- `cli/internal/plakysdk/operations.go` — generated Go operations.
- `mcp-server/src/tools/curated/` — hand-written agent workflows.
- `mcp-server/src/tools/raw/` — generated operation tools.
- `scripts/lib/` — generator ownership.
- `scripts/lib/codegen-common.mjs` — normalized operation facts shared by the
  CLI and MCP generators.
- `openapi/plaky115-operation-metadata.json` — generated operation semantics.
- `verification/tla/` & `.agents/skills/verify-plaky-safety/SKILL.md` — TLA+
  safety models (`MutationReceipts`, `InstallerReplacement`) and TLC verifier.
  `.claude/skills/verify-plaky-safety` symlinks to the skill; invoke it before
  changing a covered path and follow "Formal verification and skill
  maintenance" in `AGENTS.md` afterwards.
- `.claude/agents/` — `plaky-implementer`, `plaky-formal-verifier`, and
  `plaky-reviewer` subagent definitions (pinned model and effort, worktree
  isolation, skill preloaded).

## Choose the smallest gate

```bash
# Docs
npm run generate:docs-index && npm run docs:surface:test && npm run examples:check

# SDK
npm --prefix sdk run typecheck && npm --prefix sdk run test:types && npm --prefix sdk test

# MCP
npm --prefix mcp-server run lint && npm --prefix mcp-server test

# CLI
(cd cli && go test ./... && go build -o /tmp/plaky115 ./cmd/plaky115)

# Generated/contract surfaces
npm run generate:all && npm run generated:drift && npm run codegen:test

# Formal safety models
npm run verify:formal && npm run verify:formal:test

# Release candidate
npm run audit:all && npm run govulncheck && npm run verify

# GET-only live contract (rotated key, secure environment injection)
npm --prefix sdk run build && npm run live:read
```

Do not “fix” generated output directly. Find the owning metadata or generator,
change it, regenerate, and review the complete drift.

## Working-tree and documentation hygiene

- Preserve the current dirty work. Limit audits to tracked files with
  `git ls-files` and `git grep`; do not inspect or change ignored taskbooks,
  plans, `.env` files, build outputs, or execution ledgers.
- The focused hygiene gate is:
  `npm run docs:surface:test && npm run examples:check && npm run artifacts:audit && git diff --check`.
- `npm run audit:production` covers shipped runtime dependencies. A full
  `npm --prefix sdk audit` can additionally report development-only generator
  and test tooling; keep that distinction explicit in maintenance reports.

## Current behavior worth preserving

- The accepted contract contains exactly 35 operations (18 GETs and 17 writes).
- SDK generated API material is schema-types-only; resources are hand-written.
- Only `GET` requests retry. Writes are single-attempt even with an explicit
  idempotency key, and the SDK never generates one.
- `ItemExpand` is the exact generated `listItems` enum; undocumented values
  return HTTP 400.
- `comments.list` normalizes the API's bare array into a `PagedResult` so
  `iterate` and `listAll` remain useful.
- Item-file listing stays a bare array in SDK/CLI and a documented `data`
  envelope at the MCP boundary.
- MCP v2 separates read and mutation workflow tools and exposes bundled
  read-only `plaky://docs/*` resources.
- MCP defaults are `--mode curated --scope read`; invalid flags fail closed.
- MCP uploads take `fileBase64`/filename/media type, with a 25 MiB default and
  25 MiB hard limit. They reject path traversal/separators and never accept
  arbitrary filesystem paths.
- `searchItemsDetailed` exposes scan/truncation metadata; deprecated
  `searchItems` remains the array-returning compatibility wrapper.
- SDK and Go CSV exports are deterministic and spreadsheet-safe for headers and string cells by default.
- `CommentShape` intentionally includes both `content` and `text`.
- Dynamic user/item filters are threaded across SDK, CLI raw, and MCP raw and
  are guarded by cross-surface parity tests.
- All path IDs are canonical non-negative signed-int64 decimals and fail before
  network access. Unsafe JSON integers decode as exact decimal strings.
- SDK runtime internals and generated operation paths are intentionally private.
- A new file under `sdk/src/runtime/` must be declared: add it to
  `publicRuntimeModules` in `scripts/lib/sdk-runtime-modules.mjs` and run
  `generate:all`, or to `intentionallyPrivateRuntimeModules` in
  `scripts/audit-package-artifacts.mjs`. `npm run artifacts:audit` fails on an
  undeclared module.
- Remote HTTP is rejected except literal loopback; SDK/Go credential requests
  do not follow redirects; buffered responses default to 16 MiB with a 64 MiB
  hard ceiling.
- MCP mutation plans resolve titles to exact IDs. Conflicting compatibility
  aliases fail before network access; file plans never echo base64.
- CLI credentials prefer the environment or `--api-key-stdin`; `--api-key` is
  deprecated and must never be copied into examples.
- `updateItemField` requires `value` and `overrideSubscriptions` requires both
  arrays on every surface, because the live API clears data when they are
  omitted. The SDK body encoder also refuses `NaN`, `Infinity`, an invalid
  `Date` and array holes, which JSON would send as `null`.
- Raw MCP and the raw CLI make the same accept or reject decision for a body;
  `scripts/test-cross-surface-parity.mjs` declares every difference as a class
  with a reason and a pinned row list, fails on an undeclared one, and holds
  `cli/README.md` to the same list.
- SDK response-position enums are open (known values or any string); the
  generated `PlakyOpenApiComponents` types stay closed like the contract.
- `destructiveHint` (13 of 17 writes) is separate from the destructive scope
  (six operations). `idempotentHint` is `false` for `moveItemToGroup` and
  `updateItemComment`: a live repeat changed `ranking` and `updatedAt`.
- The configured API key is redacted by exact value as well as by pattern;
  structured data goes through `redactRecord` so IDs and numbers stay exact.
- CLI exit status `3` is a failed API request with no write in doubt, `4` a
  started write with an unconfirmed outcome. `items-bulk-update` reports the
  worst report row (`4` ambiguous, `3` rejected, `1` nothing sent).
- A value the caller gave is sent as given or refused, never dropped: every
  surface refuses `1e400`, MCP tools refuse an own `__proto__` key and an
  integer outside the safe range (a fraction arrives at MCP as the nearest
  double, which the tool cannot tell from the digits given), the SDK refuses binary data, an object JSON
  would send as `{}` although it holds something, and a header HTTP cannot
  carry (an object property that is `undefined`, a function or a symbol is left
  out, as JSON leaves it out), and the CLI refuses an empty value of a text
  flag and an empty entry of a repeated flag.
- `client.options.apiKey` is a provider function, and SDK pre-network refusals
  arrive as rejections. Each write body is serialized once; that copy is
  judged and sent.
- A mode and scope selection that mounts no MCP tool is a usage error.
- `plaky115 commands` prints the command list as JSON without a key or a request;
  exit status `4` means a write in doubt, not a missing key.
- Request pacing is off unless the caller gives a rate, and waits before dispatch.
- The size of `tools/list` has a budget per mode (`tool-selection.test.mjs`).
- The MCP HTTP listener lets an admitted caller read a `413`, `415` or `405`
  sent mid-upload by discarding at most 64 MiB for at most 30 seconds; a
  request refused before admission gets no discard and no body read.
- A key equal to a word of the MCP result envelope, or to a word the SDK or the
  server writes into a receipt or an API problem itself, is not redacted there
  (`MCP_ENVELOPE_NAMES`/`MCP_ENVELOPE_VALUES` in `compaction.ts`, `keeping` in
  `mutations.ts`, `PROBLEM_NAMES` in `errors.ts`). Values are always searched.
- The MCP HTTP listener serves one request per connection at a time, refuses a
  pipelined request with HTTP 400 before dispatch, and drains in-flight
  requests for up to 10 seconds on shutdown. Skills follow `--mode`, not
  `--scope`.
- `docs/api-behavior.md` tags each statement with its evidence class; keep a
  live observation dated and do not promote an inference to an observation.

## Live and release work

`npm run live:read` is GET-only. `npm run live:sweep` requires separate
sacrificial mutation authorization, `PLAKY115_SMOKE_ALLOW_ARCHIVE=1`, all four
surfaces passing, and zero discovered/leftover/tracked artifacts. Credentials
belong only in secure environment injection, never command text or files.
GET-only acceptance requires all 18 reads on both surfaces; only the paired
item-file prerequisite skips are valid. Direct live adapters use the shared
bounded/exact JSON reader, and cleanup pagination must remain capped.

Before a release, verify the GitHub environments and both npm trust relationships
outside the repository. Never create a tag until versions are absent and all
gates are green. After publication, run `scripts/verify-npm-attestation.mjs`
against the peeled tag commit; static workflow correctness is not provenance.
The verifier binds the exact registry digest and repository/tag dependency URI
to that commit.

## Public documentation

This is a public repository. Keep docs user-, contributor-, security-, or
maintainer-facing. Do not commit execution ledgers, taskbooks, agent plans,
credentials, realistic workspace data, or claims unsupported by a current test
or live receipt.
