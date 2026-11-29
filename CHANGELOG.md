# Changelog

All notable user-visible changes are recorded here. The project follows
semantic versioning from `0.2.0` onward.

## Unreleased

- Cover all 35 public Plaky operations (18 GETs and 17 writes): move items
  between groups, read or replace subscribers, set initial user and team
  subscribers at creation, and include `DEPENDENCY` attribute scheduling types.
- Reconcile 8 live-verified nullable response fields (`UserDetails.*`,
  `ItemAttributeDefinition.description`, `NumberConfiguration.customUnitValue`)
  in the OpenAPI 3.1 overlay and narrow discriminated attribute definitions.
- Migrate MCP to `@modelcontextprotocol/server@2.4.0`, protocol revision
  `2026-07-28`, and native Zod 4; remove Bun, legacy MCP v1 dependencies,
  `plaky_execute_workflow`, and the duplicate `plaky_workspace_context.value`
  alias. Expose 6 curated and 35 raw tools (41 total) plus read-only
  `plaky://docs/*` resources.
- Bind MCP mutation receipts to the transport dispatch boundary (delivering
  completed receipts on raw success, classifying oversized HTTP 400 as definite
  failure, validating canonical created IDs, and binding upload plans by digest
  with canonical executable plan inputs).
- Reject SDK interceptor HTTP method rewrites pre-dispatch (`PlakyReadOnlyError`
  / `PlakyError`), surface undocumented write statuses (such as HTTP 202) as
  `PlakyUnexpectedStatusError` / Go `*UnexpectedStatusError`, suppress reflected
  signed download URLs on transport/decode errors, redact `PlakyApiError`
  serialization, and support resumable CSV `csvSchema` continuation.
- Build the SDK and MCP with TypeScript `7.0.2` on Node.js, bump Go to
  `1.26.11` (clearing all Go stdlib and npm audit vulnerabilities), retry
  transient GETs in the Go CLI, harden stdin cancellation, protect CSV headers
  and string cells, and require PowerShell `7.2+` for atomic Windows binary
  replacement with verified backup recovery.
- Add TLA+/TLC 2.19 formal verification models (`MutationReceipts` and
  `InstallerReplacement`) wired into `npm run verify:formal` and `npm run verify`,
  and split npm OIDC release publication into isolated build and publish jobs.

## [1.0.14] - 2026-09-06

- Isolate generator determinism tests from tracked output files so concurrent
  Node test workers cannot create platform-specific release-gate races.

## [1.0.13] - 2026-09-06

- Update the CLI build toolchain to Go 1.26.6 to include current standard-library
  security fixes.
- Refresh MCP transitive dependency overrides for `qs` and `fast-uri`; both
  published packages pass the production dependency audit.
- Fix tool discovery for MCP builds and docs generation.
- Refresh the upstream OpenAPI provenance after confirming the live source and
  supplied document retain the same contract.

## [1.0.1] - 2026-08-03

Maintenance release for the SDK, CLI, MCP server, and release tooling.

### Correctness and safety

- Preserve resolver cancellation and direct exact-ID lookups across SDK
  workflows, and retry a failed pagination fetch without skipping its page.
- Fail closed on empty CLI pages that claim more data, while keeping raw and
  curated SDK, CLI, and MCP behavior in parity.
- Make post-release npm signature verification install the inspected registry
  package before checking its signatures.

### Release and documentation

- Refresh dependency overrides, package audits, secret scanning, package
  surface checks, and public safety documentation.

## [1.0.0] - 2026-07-28

First stable release of the SDK, CLI, MCP server, generators, and release
contract.

### Security and correctness

- Require HTTPS for remote API hosts, block credential-bearing redirects and
  cross-origin interceptor rewrites, validate request options, and bound
  buffered responses to a configurable 16 MiB default and 64 MiB ceiling.
- Preserve signed 64-bit identifiers as exact decimal strings, reject unsafe
  numbers and non-object required JSON bodies, and fail closed on malformed Go
  response envelopes and cross-surface parity drift.
- Keep writes single-attempt, identity resolution unambiguous, signed download
  URLs in memory only, and live cleanup scoped to one exact run UUID.

### SDK, CLI, and MCP

- Add exact Item Group and item-file resolvers plus plan-first MCP create/update
  workflows with resolved-target receipts, validated base64 uploads, negotiated
  progress, and cancellation.
- Add CLI API-key stdin input, deprecate argv credentials through 1.x, and make
  both installers checksum-bound, archive-safe, atomic, and rollback-aware.
- Split curated CLI commands by resource and centralize normalized generator
  descriptors without changing command, tool, or package export names.

### Verification and release

- Add recurring GET-only coverage for the documented reads, production npm
  audits, pinned Go vulnerability checks, verification-inventory enforcement,
  and Linux/macOS/Windows compatibility jobs.
- Bind npm and CLI publication to the exact immutable tag commit, verify npm
  provenance and package digests after publication, and document the stable
  compatibility policy, threat model, and release evidence contract.

## [0.2.0] - 2026-07-27

First complete public release of the hand-crafted Plaky toolkit.

### TypeScript SDK

- Added resource-oriented Item Group and item-file APIs.
- Added generated schema types while keeping operation modules private.
- Added typed IDs, request/response metadata, interceptors, cancellation,
  dynamic authentication/headers, rate-limit snapshots, and detailed errors.
- Added paginated iterators, detailed item search, and deterministic
  spreadsheet-safe CSV export.
- Restricted automatic retries to `GET`; writes remain single-attempt.
- Preserved `PlakyClient`, `requestWithResponse`, runtime exports, and additive
  `CommentShape` compatibility.

### Go CLI

- Added operation-shaped raw commands plus curated discovery, export, item,
  comment, group, and file workflows.
- Added dry-run/confirmation controls, stdin/file JSON bodies, streaming file
  uploads, versioned user agent, installers, and GoReleaser archives.
- Added complete pagination, detailed search metadata, and canonical CSV output.

### MCP server

- Added curated read/mutation workflows and generated raw tools.
- Added structured results/errors, conservative output schemas, safe defaults,
  explicit scopes, upload bounds, and sensitive download-link handling.
- Default startup is curated/read-only; write and destructive tools are opt-in.

### Contract, security, and release

- Added deterministic local OpenAPI overlay, operation metadata, codegen, drift,
  cross-surface parity, and upstream freshness checks.
- Added centralized API-key redaction, direct filesystem secret scanning,
  package-content audits, consumer smoke tests, and exact action pinning.
- Added OIDC npm publishing with provenance and multi-platform CLI releases.
- Added UUID-scoped sacrificial live proof across API, SDK, CLI, and MCP with
  exact-ID cleanup and a single mutation-attempt budget.

[1.0.14]: https://github.com/apet97/plaky115/releases/tag/v1.0.14
[1.0.13]: https://github.com/apet97/plaky115/releases/tag/v1.0.13
[1.0.1]: https://github.com/apet97/plaky115/releases/tag/v1.0.1
[1.0.0]: https://github.com/apet97/plaky115/releases/tag/v1.0.0
[0.2.0]: https://github.com/apet97/plaky115/releases/tag/v0.2.0
