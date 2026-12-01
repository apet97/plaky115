# Threat Model

Plaky115 is local client software. It trusts the caller, the installed package
or binary, the selected Plaky API host, and the platform TLS/root store. It does
not trust remote redirects, response sizes, workspace content, archive contents,
or ambiguous human-readable entity references.

## Controls

- API keys come from providers, environment variables, or CLI stdin. They are
  redacted from errors and never belong in argv, files, logs, or screenshots.
  An SDK client holds a string key inside a provider function, so printing or
  serializing the client does not show it, and a request's own errors are
  redacted with its key whatever else the process does. A key equal to a word
  of the MCP result envelope does not hide the outcome of a write. See
  `security/plaky-api-key-grammar.md`.
- Text that is not well-formed Unicode and a number no double holds are
  refused on every surface before any request, and so are, on MCP, an integer
  the JSON parser has rounded and an own `__proto__` key. None is repaired or
  replaced. On 2026-11-29 the API answered 200 to an unpaired surrogate and
  stored `?` in its place, and answered 200 to `1e400`, after which a read of
  that item with its fields and later field writes to it returned 500. See
  `docs/api-behavior.md`.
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
  replacing item subscribers requires destructive scope. A mode and scope
  selection that mounts no tool is a usage error before any credential is
  read, so a server never starts with an empty tool list. Uploads accept validated
  base64 and names, never local paths, and upload plans bind execution by digest.
- MCP skills are static text bundled with the package and served only in the
  modes that mount curated tools. They carry no workspace data and grant no
  scope: a skill can name a tool that the startup scopes did not mount.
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

## MCP HTTP listener

The optional `--transport http` listener adds one inbound boundary. stdio, the
default, has none. The listener trusts the operator who starts it, the holder
of the bearer token, and, for a remote bind, the TLS-terminating proxy in front
of it. It does not trust the `Host` or `Origin` header, the request body, its
size or its timing.

- One process serves one Plaky API key and one scope set chosen at startup.
  The bearer token is a separate shared secret, refused if equal to the API
  key, and every holder gets the whole startup scope set. There is no OAuth,
  no per-caller scope, no tenant isolation and no hosted control plane. A
  programmatic `tokenVerifier` only admits or refuses a bearer; scopes in its
  result are ignored.
- DNS rebinding and cross-site requests: `Host` must name an allowed hostname
  and a present `Origin` must be allowed, both before authentication; no CORS
  headers are emitted.
- Network exposure: the bind is loopback unless remote bind, allowed hostnames
  and either a token of 32 characters or more or a programmatic verifier are
  all supplied. The listener is plain
  HTTP, so a remote bind without a TLS proxy exposes the token.
- Token guessing: comparison is constant-time over SHA-256 digests. There is
  no rate limit or lockout, so the token must be high-entropy and the port
  restricted.
- Resource exhaustion: bodies are bounded during receipt (4 MiB default,
  35 MiB maximum) and header, request and keep-alive timeouts are fixed. There
  is no connection cap. The operator sets the body limit with
  `plaky115-mcp --transport http --max-body-bytes <num>`, a plain decimal
  integer from 1 to 36700160 (default 4194304). Any other value is a usage
  error, reported before the API key and the token are read and before the
  port is bound, so a mistyped limit never starts a listener with a different
  one.
- Refused uploads: a request refused while its body is still arriving (413
  for a body over the limit, 415 for another media type, 405 for another
  method) is never dispatched. For a request that passed the route, `Host`, `Origin` and
  authentication checks, the listener then reads and drops the rest of the
  body, unbuffered, until it ends, the caller closes, more than 64 MiB has
  been dropped or 30 seconds have passed, so that the caller can read the
  status instead of a reset. An authenticated caller can therefore make the listener
  read about 64 MiB and hold one connection for up to 30 seconds per refused
  request, and with no connection cap can do so on many connections at once.
  A request that failed one of those checks gets no discard: its body is not
  read or waited for and the connection closes at once. Once the route matches
  and `Host` is well-formed, a declared over-limit length is answered 413
  whatever the allowed-hostname, `Origin` and authentication checks say, so
  the limit is observable without the token, and a programmatic
  `tokenVerifier` is called for such a request when it carries a well-formed
  bearer. A request refused before it is authenticated gets no discard,
  whatever its status. (`mcp-server/test/http-body-limit.test.mjs`,
  `mcp-server/test/formal-http.test.mjs`)
- Token verifiers: a programmatic `tokenVerifier` that throws, rejects or is
  still pending when its caller disconnects refuses the request and dispatches
  nothing, and neither it nor a later abort can end the process. There is no
  deadline for a verifier, so one that never settles holds its request until
  the caller disconnects. (`mcp-server/test/http-token-verifier.test.mjs`)
- Cost of judging a body: the exact-body check is linear in the size of the
  body and builds a path only for something it refuses, so a body inside the
  limit cannot make it exhaust the heap. (`mcp-server/test/exact-body.test.mjs`)
- Lost receipts: shutdown drains in-flight requests, and waits for admitted
  callers to close, for up to 10 seconds together. A client disconnect after
  dispatch, or a write that outlives the grace period, leaves an outcome the
  caller must read back. So does a receipt that a client has not read when the
  grace period ends (`mcp-server/README.md`, "The end of a connection", lists
  the other cases). A connection serves one request
  at a time: a pipelined request is refused undispatched, so it can neither
  run behind a response that closes the connection nor close it under an
  earlier write's receipt. A pipelined `CONNECT` still drops the connection
  and counts as a disconnect.
- Residual risk: any local process that can read the token and reach the port
  acts with the startup scopes.

Custom transports are inside the caller's trust boundary: a custom `fetch` or
`http.Client` must preserve TLS, no-redirect credential handling, cancellation,
and response limits. See `SECURITY.md` for reporting and operational guidance.
