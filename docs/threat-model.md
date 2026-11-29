# Threat Model

Plaky115 is local client software. It trusts the caller, the installed package
or binary, the selected Plaky API host, and the platform TLS/root store. It does
not trust remote redirects, response sizes, workspace content, archive contents,
or ambiguous human-readable entity references.

## Controls

- API keys come from providers, environment variables, or CLI stdin. They are
  redacted from errors and never belong in argv, files, logs, or screenshots.
- Remote HTTP is rejected; literal loopback HTTP is a development exception.
  Credential-bearing SDK and Go requests use manual/no redirect behavior, and
  SDK interceptors cannot change the configured origin or HTTP method.
- Buffered bodies are bounded to prevent memory exhaustion. Streaming remains
  explicit. Timeouts and retry counts must be finite and non-negative.
- Only GET requests retry. Writes are sequential and single-attempt. Ambiguous
  or conflicting entity references fail before a write, created-object responses
  require canonical int64 IDs, and undocumented 2xx write statuses (such as HTTP
  202) surface as ambiguous errors rather than completions.
- MCP starts curated/read-only. Write and destructive scopes are opt-in;
  replacing item subscribers requires destructive scope. Uploads accept validated
  base64 and names, never local paths, and upload plans bind execution by digest.
- Plaky applies board field permissions to reads and writes. Hidden field
  definitions are omitted from board details and visible read-only fields
  can retain a board default on create.
- Signed file URLs are bearer capabilities. They are returned only on request
  and are never followed, persisted, logged, summarized, or reflected through
  transport/decode error causes or bodies.
- Installers bind an exact release archive to its exact `checksums.txt`, reject
  unsafe/non-regular archive entries, apply bounded redirects and streaming
  limits, and atomically replace the validated binary with a recoverable backup
  (requiring PowerShell `7.2+` on Windows).
- Critical mutation-receipt and installer-replacement invariants are modeled and
  exhaustively checked with TLC 2.19 (`verification/tla/`, `npm run verify:formal`).
- npm release tarballs are inspected before publication: compressed/unpacked
  sizes, entry paths/types, package snapshots, all-byte secret scans, consumer
  installation, SHA-256/SHA-512/SRI, and immutable provenance are bound to one
  digest manifest.
- npm publication is OIDC-only and tag-bound. Checkout HEAD, peeled tag commit,
  workflow ref, package versions, registry digest, and provenance must agree.

Custom transports are inside the caller's trust boundary: a custom `fetch` or
`http.Client` must preserve TLS, no-redirect credential handling, cancellation,
and response limits. See `SECURITY.md` for reporting and operational guidance.
