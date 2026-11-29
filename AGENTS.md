# Agent Guide

Plaky115 is an unofficial, hand-crafted TypeScript SDK, Go CLI, and MCP server
for the Plaky public API. This file is the shared engineering contract for any
agent editing the repository.

## Published surfaces

- `sdk/` publishes the npm package `plaky115`.
- `cli/` builds the Go/Cobra binary `plaky115`.
- `mcp-server/` publishes the npm package `plaky115-mcp`.
- `api-1.yaml`, `overlays/`, and operation metadata own the contract.
- `scripts/lib/` owns generated TypeScript, Go, CLI, MCP, and docs-index output.

Do not migrate the repository to an external generation vendor. Preserve these
public contracts unless a breaking change is explicitly requested:

- `import { PlakyClient } from "plaky115"`
- `client.requestWithResponse(...)`
- `plaky115/runtime/http.js`
- existing CLI command names and the six curated and 35 raw MCP tool names
- schema-types-only generated SDK output; resource methods remain hand-written

## Toolchain and setup

- Node.js `>=22.12`; CI tests `22.12.0`, `24`, and `26`.
- Both package builds use TypeScript `7.0.2`. MCP uses native Zod 4 and
  `@modelcontextprotocol/server@2.4.0` for protocol revision `2026-07-28`.
- Go `1.26.11`, Ruby `3.3`, GoReleaser `2.15.2`, and Java 21 with pinned TLA+
  tools `v1.7.4` (TLC 2.19, `TLA2TOOLS_JAR`) for `npm run verify:formal`.

```bash
npm --prefix sdk ci
npm --prefix mcp-server ci
(cd cli && go mod download)
```

## Source ownership

- Never hand-edit files with an `AUTO-GENERATED` header.
- Change generators or metadata, then run `npm run generate:all`.
- `scripts/lib/codegen-common.mjs` owns the normalized operation descriptor;
  Go and Zod formatting stays in the target generator.
- `scripts/postgen-dx.mjs` owns package metadata and SDK runtime exports; it is
  the last generator `generate:all` runs, before the post-generation
  `test:surfaces` check. `npm run artifacts:audit` fails if a module under
  `sdk/src/runtime/` is not declared public (`publicRuntimeModules` in
  `scripts/lib/sdk-runtime-modules.mjs`, shared by `postgen-dx.mjs` and
  `audit-package-artifacts.mjs`) or private (`intentionallyPrivateRuntimeModules`
  in `scripts/audit-package-artifacts.mjs`).
- SDK transport is public at `sdk/src/runtime/http.ts`; helpers under
  `sdk/src/runtime/internal/` remain private package paths.
- Raw CLI JSON writes require `--body`; raw deletes require `--confirm`.
- CLI credentials prefer `PLAKY115_API_KEY` or `--api-key-stdin`; do not add a
  new argv/config-file credential path.
- MCP upload accepts base64 plus filename/media type, never a local path.
- Every spec query parameter must be threaded or explicitly classified by the
  metadata tests. Array serialization follows OpenAPI `explode` metadata.
- Path IDs are canonical non-negative signed-int64 decimals. Numbers above the
  JavaScript safe-integer limit use strings, and malformed IDs fail before I/O.

## Repository hygiene

- Preserve unrelated dirty work. For repository audits, restrict searches to
  tracked files with `git ls-files` and `git grep`; do not inspect, delete, or
  modify ignored local taskbooks, plans, `.env` files, build outputs, or
  execution ledgers.
- For docs or hygiene work, run `npm run docs:surface:test`,
  `npm run examples:check`, `npm run artifacts:audit`, and `git diff --check`.
- TypeScript strict/no-unused checks, Go tests/vet, and surface gates are useful
  dead-code signals but are not an exhaustive exported-symbol analysis. A
  tracked script or test must be reachable from a package/workflow command or
  explicitly documented as manual before it is kept as maintained code.
- `npm run audit:production` covers published runtime dependencies only. A full
  `npm audit` also includes development tooling; report those findings
  separately and keep both lockfiles installable with `npm ci`.

## Verification by change type

Focused SDK:

```bash
npm --prefix sdk run typecheck
npm --prefix sdk run test:types
npm --prefix sdk test
```

Focused MCP and CLI:

```bash
npm --prefix mcp-server run lint
npm --prefix mcp-server test
(cd cli && go test ./... && go build -o /tmp/plaky115 ./cmd/plaky115)
```

Generated or contract changes:

```bash
npm run generate:all
npm run generated:drift
npm run codegen:test
npm run status:surfaces:strict
```

Documentation changes:

```bash
npm run generate:docs-index
npm run docs:surface:test
npm run examples:check
npm run artifacts:audit
git diff --check
rg -n "s[p]eakeasy|S[p]eakeasy|x-s[p]eakeasy|\\.s[p]eakeasy" . -g '!**/node_modules/**' -g '!**/.git/**'
```

If published package contents change, run `npm run packsnapshot:write` and
commit both package snapshot baselines.

Release-grade gate:

```bash
npm run verify
npm run verify:formal
npm run audit:all
npm run govulncheck
(cd sdk && npm pack --dry-run --json)
(cd mcp-server && npm pack --dry-run --json)
npm run package:consumer-smoke
npm run secret:scan
```

## Formal verification and skill maintenance

`.agents/skills/verify-plaky-safety/SKILL.md` is the one authoritative
verification skill. `.claude/skills/verify-plaky-safety` is a symlink to that
directory so Claude Code discovers it; never replace the link with a copy.
`.claude/agents/` defines the `plaky-implementer`, `plaky-formal-verifier`, and
`plaky-reviewer` subagents, each preloading the skill in an isolated worktree.

The skill's coverage record names the product paths each TLA+ model describes.
A change to a covered path, to code that moved out of one, to new code that
reaches the same dispatch, receipt, scope, MCP delivery, or installer state, or
to `verification/tla/`, `scripts/verify-formal.mjs`, or a coupled trace test
requires all of the following before merge:

1. `npm run verify:formal` and `npm run verify:formal:test` exit zero on the
   changed tree, with every baseline invariant exhausted and every negative
   control violating its named invariant.
2. The maintenance loop (`/maintain-formal-verification-skill`) classifies the
   change and updates the model, runner, traces, and coverage record so each
   modeled action again points at current code.
3. The sync commit moves only after steps 1 and 2 pass on the commit it will
   name, in a change separate from any product fix.

Do not weaken an invariant, shrink a bound, or alter a negative control to make
a run pass. Report PowerShell and native Windows runtime skips separately; a
source-order check is not runtime validation. TLC results are bounded
model-checking evidence, not a proof of general implementation correctness.

## Live proof

GET-only proof needs a securely injected, rotated key but no mutation approval:

```bash
npm --prefix sdk run build
npm run live:read
```

Acceptance requires all 18 reads per API and SDK surface; only the paired
`getItemFile`/`getItemFileDownload` skips are allowed when no file exists.

Run only with explicit permission for sacrificial data:

```bash
PLAKY115_API_KEY=... \
PLAKY115_SMOKE_SPACE_ID=... \
PLAKY115_SMOKE_BOARD_ID=... \
PLAKY115_SMOKE_ALLOW_ARCHIVE=1 \
npm run live:sweep
```

Never print environment values. Acceptance requires API, SDK, CLI, and MCP
sections to pass and final cleanup to report zero discovered, leftover, and
tracked artifacts. One run-scoped exact-ID mutation budget spans surface probes
and cleanup; never retry an ambiguous write or broaden cleanup to a generic
prefix. Direct live adapters must preserve unsafe integer IDs as exact strings,
bound response bodies, and cap cleanup pagination.

## Release contract

Before pushing `main` or a release tag:

1. Commit all intended changes and require clean status.
2. Run the complete release-grade gate and `npm run secret:scan`.
3. Run live proof when the release scope or user requires it.
4. Verify exact package versions are absent from npm.
5. Verify GitHub environment `npm-release` and both npm trusted publishers use
   repository `apet97/plaky115`, workflow `release-npm.yml`, environment
   `npm-release`, and allowed action `npm publish`.

The tag workflows publish npm with OIDC/provenance and build CLI archives with
GoReleaser. They are tag-only: workflow ref, checkout HEAD, peeled tag commit,
and `GITHUB_SHA` must match. Never use a long-lived publish token, reuse or move
a tag, or claim success before registry, attestation, and asset checks. Verify
provenance against the exact repository/tag dependency URI and its commit, not
an arbitrary `gitCommit` entry.

## Compatibility notes

- Only `GET` requests retry; writes remain single-attempt with or without an
  explicit idempotency key.
- Remote transport is HTTPS-only; literal loopback HTTP is test/development
  only. Credential-bearing requests do not follow redirects. Buffered bodies
  default to 16 MiB and cannot exceed 64 MiB.
- `CommentShape` exposes API `content?: string` and compatibility `text?: string`.
- Unsafe JSON integer literals decode to exact decimal strings; safe integers
  retain number compatibility.
- `listUsers` filters and `listItems` filters must stay in parity across SDK,
  CLI raw, and MCP raw.
- SDK runtime internals and generated operation paths must remain unexported.
- Signed download URLs are bearer capabilities: return only when requested and
  never log, persist, follow, or include them in summaries.

## Security, license, and writing

- Never commit or print API keys, npm credentials, OTPs, or signed URLs.
- Redaction is centralized in SDK `redact`/`redactRecord` and Go
  `plakysdk.RedactSecrets`; do not add package-local key regexes.
- Keep the unofficial/non-affiliation notice in root/package READMEs, CLI help,
  and MCP instructions.
- Root and npm packages ship the MIT `LICENSE`.
- Write concrete commands and behavior. Avoid promotional filler, vague quality
  claims, internal task history, and duplicated documentation.
