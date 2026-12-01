# Security

Plaky115 is an unofficial toolkit for the Plaky public API. It is not affiliated
with Plaky or CAKE.com.

## Reporting a vulnerability

Report suspected vulnerabilities through GitHub Security Advisories on the
repository (`Security` tab -> `Report a vulnerability`), or open a minimal issue
that omits secrets and reproduction credentials. Do not include API keys, real
workspace data, or `plk_` values in reports.

Please include: affected surface (SDK, CLI, or MCP server), version or commit,
a minimal reproduction, and the observed versus expected behavior.

## Scope

This project ships client code; it does not run a hosted service. The security
surface is local credential handling, transport, and the request/response path.
The MCP server can also listen on HTTP for a single operator; see
[MCP HTTP transport](#mcp-http-transport).

### API key handling

- Keys are read from the environment (`PLAKY115_API_KEY`, with
  `PLAKY115_API_KEY_AUTH` as a compatibility fallback) or from a caller-supplied
  provider. They are sent as the `X-API-Key` header.
- The CLI `--api-key-stdin` path keeps one-shot credentials out of argv. The
  deprecated `--api-key` flag warns without echoing its value.
- The toolkit keeps keys out of what it writes itself: error text, warnings,
  receipts, the CLI error envelope and bulk report, MCP tool results and tool
  errors, and live-sweep output. The SDK, MCP server, CLI, and live sweep use
  the grammar and sole marker in `security/plaky-api-key-grammar.md`. Keys
  never belong in screenshots or docs. Successful response data is passed
  through: the CLI prints it on stdout and the SDK returns it to its caller
  without redaction. An MCP tool result is redacted as decoded data, except
  that a word of the server's own result envelope stays readable in its own
  position when the configured key equals it; see the grammar document.
- An SDK client configured with a string key keeps it inside a provider
  function, so `client.options.apiKey` is a function and logging, inspecting,
  serializing, cloning or spreading the client, a resource or an options
  object does not show the key. A request's own errors are redacted with its
  key for as long as the request runs, however many other keys the process
  uses; the cap of 64 remembered keys applies only to `redact` and
  `redactRecord` called outside a request.
  (`sdk/test/configured-key.test.mjs`)
- `npm run secret:scan` is the required pre-push gate. It scans tracked and
  non-ignored working-tree files directly, plus `.live-artifacts`, and fails on
  any token-shaped value or scanner I/O error without printing the matched value.
- Rotate a key immediately if it is shared in chat, pasted into a file, or used
  in a sacrificial smoke run.

### Transport

- Remote requests require HTTPS. Literal loopback HTTP (`localhost`, `127/8`,
  and `::1`) is accepted only for local development and tests.
- SDK and Go transports do not follow redirects while carrying `X-API-Key`.
  A custom `fetch` or `http.Client` must preserve that rule and TLS validation.
- Buffered success and error bodies default to a 16 MiB ceiling; SDK callers
  may lower it or raise it only to the 64 MiB hard ceiling. Explicit streaming
  responses are not buffered.
- The default base URL is `https://api.plaky.com`. Real workspaces are
  account-prefixed (for example `https://<account>.api.plaky.com`); set
  `serverURL` (SDK), `--server-url` (CLI), or `PLAKY115_BASE_URL` (live sweep) to
  your account host. See `docs/api-behavior.md`.

### Idempotency and replay

- Mutating requests attach an idempotency key only when the caller supplies one,
  and mutations are never retried automatically. The key is forwarded as the
  `Idempotency-Key` header and nothing more: Plaky's contract documents no
  write deduplication, and on 2026-11-29 two `createItemComment` requests with
  one key created two comments (`[live 2026-11-29]`). Do not treat a key as
  protection against a repeated write, and it is not an authentication or
  anti-tamper mechanism. Treat the API key as the only authentication
  credential. See `docs/api-behavior.md`.

### Signed download links

- Item-file download URLs are short-lived bearer capabilities. Anyone who has a
  still-valid link may be able to download the file without an API key.
- Return a requested link directly to the requesting MCP client, but do not log,
  persist, include, or paste the URL in live-sweep summaries, bug reports, chat,
  screenshots, or diagnostics. The live harness validates the link in memory and
  records only that a URL was present plus its expiry duration.
- Do not prefetch or follow a signed link as part of validation. If a link leaks,
  treat it as sensitive until it expires and rotate or replace the underlying
  file when the exposure warrants it.

### Live-sweep privacy

- Live preflight must finish before any mutation: key presence, sacrificial
  numeric space/board IDs, explicit archive acknowledgement, and all enabled
  builds are mandatory.
- Live stdout/stderr is machine-readable and allowlisted. It may contain fixed
  surface/operation/status strings, numeric counts or IDs, and sanitized
  booleans. It must not contain raw response bodies, workspace content, user
  identity data, fixture content, API keys, or signed URLs.
- Cleanup is shared across normal failure, SIGINT, and SIGTERM. A 404 means the
  exact artifact is already absent; timeouts and all other cleanup errors remain
  failures, and the final paginated rescan must report zero run-owned artifacts.

### Webhooks (none exposed)

- Plaky's public API exposes no webhooks endpoint, and the generated OpenAPI
  types declare no webhooks. `GET /v1/public/webhooks` returned `404` on the
  generic host on 2026-11-29 (`[live 2026-11-29]`). On the tenant host it
  returned `404` in June 2026 (`[live June 2026]`) and has not been probed
  since. The SDK ships no webhook-verification helper.
- If Plaky later documents webhooks and a signing scheme, add a verifier aligned
  to the confirmed scheme. See `docs/api-behavior.md`.

## MCP destructive model

Two separate facts describe a write.

- **Scope, enforced by the server.** Six operations mount only with
  `--scope destructive` in addition to `--scope write`: the four deletes
  (item, comment, item group, item file), archiving an item group and replacing
  item subscribers. The raw CLI requires `--confirm` for the same six.
  Replacing subscribers is in this class because it can remove every user and
  team; the curated plan shows additions and removals before execution.
- **`destructiveHint`, advice to the host.** MCP defines the annotation as
  "may perform destructive updates" when `true` and "performs only additive
  updates" when `false`. It is `false` only for the four tools that add a
  record: creating an item, a comment or an item group, and uploading a file.
  Every other write carries `true`, including the seven that need only
  `--scope write` because they overwrite or move existing data: updating one
  field or several fields, an item group, a comment or a file, replacing
  comment reactions and moving an item to another group.

The server does not prompt. A host that confirms calls should use
`destructiveHint`; an operator who wants deletes, archives and subscriber
replacement to be impossible should withhold the destructive scope.
Annotations are hints and are not an access control.

A mode and scope selection that mounts no tool is a usage error, so a server
never starts with an empty tool list. Every curated tool needs `read`, and the
destructive raw tools also need `write`: `--mode curated` without `read`, and
`--scope destructive` alone in any mode, are refused with exit status 2 before
the API key or the HTTP token is read, and the message names the scope to add.
The programmatic constructors throw the same error, the HTTP ones before a
listener exists. (`mcp-server/test/tool-selection.test.mjs`)

An MCP tool never drops a `__proto__` property from a request body in silence
and never sends an integer the JSON parser has already rounded. It refuses,
before any request, a body with an own `__proto__` property, which a copy of
the parsed object would drop, and a body number that is an integer outside the
safe range. A write tool returns a failed receipt with `attempted: false`, and
`plaky_plan_mutation` returns a validation error and no plan. See the
[field value rules](docs/api-behavior.md#field-values).

Plaky enforces field permissions for the credential used on every surface.
Hidden fields are omitted from board metadata and item reads. See the
[create, update and search behavior](docs/api-behavior.md#field-permissions).

## MCP HTTP transport

`plaky115-mcp --transport http` is an optional listener for one operator. stdio
remains the default. The flags, limits and status codes are in the
[MCP guide](mcp-server/README.md#http-transport).

Trust boundary:

- One process holds one Plaky API key, one mode and one scope set, all fixed at
  startup. Every accepted caller acts with that key and those scopes. There is
  no per-caller identity, no tenant separation and no way to change scopes at
  run time.
- The bearer token (`PLAKY115_MCP_HTTP_TOKEN`) is a shared secret that admits a
  caller to the listener. It is not the Plaky API key, startup refuses a token
  equal to the key, and it is never sent to Plaky. Anyone who holds it has the
  full startup scope set, so store and rotate it like the API key. Changing it
  requires a restart.
- The transport implements no OAuth, no authorization-server metadata and no
  token issuance. A programmatic `tokenVerifier` can accept bearers checked
  elsewhere, but its result only admits or refuses the request. The scopes it
  returns are not used to narrow or widen tools. Do not use it to give
  different callers different privileges.
- It is not multi-tenant and not a hosted control plane. Run one process per
  API key and per privilege level.

Controls:

- The default bind is `127.0.0.1`. A non-loopback bind fails at startup unless
  remote bind is explicitly enabled, at least one allowed hostname is named,
  unauthenticated mode is off and the static token has 32 characters or more.
  A programmatic `tokenVerifier` satisfies the last condition without any
  strength check, so its strength is the integrator's responsibility. A
  verifier that throws or rejects refuses the request, and one still pending
  when its caller disconnects is no longer awaited: nothing is dispatched and
  its later answer is ignored. The listener sets no deadline of its own for it.
- The token is at least 16 printable ASCII characters and is compared in
  constant time over SHA-256 digests. Exactly one authentication mode can be
  configured; zero or several fail before the listener exists. Unauthenticated
  mode is programmatic only and limited to loopback hostnames.
- `Host` is checked against the allowed hostnames on every request
  (DNS-rebinding defense). `Origin`, when present, must be an allowed `http` or
  `https` origin; `null` and extension origins are refused. No CORS headers are
  emitted. Both checks run before authentication.
- Request bodies are limited to 4 MiB by default while they are received and
  before any tool runs. `--max-body-bytes` or the programmatic
  `maxRequestBodySize` sets the limit, up to 35 MiB. Header, request and
  keep-alive timeouts are 15, 120 and 5 seconds.
- A request refused while its body is still arriving is answered with
  `Connection: close`, and nothing is dispatched: `413` for a body over the
  limit, `415` for a media type other than JSON, `405` for a method other than
  `POST`. What happens to the rest of the upload depends on whether the request
  passed the route, `Host`, `Origin` and authentication checks:
  - If it did, the listener keeps the connection open so the caller can read
    the status instead of a connection reset. It reads the remaining body and
    drops it without buffering, and ends the connection when the body ends, the
    caller closes, more than 64 MiB (`MCP_HTTP_REFUSED_BODY_DISCARD_BYTES`) has been
    dropped, or 30 seconds (`MCP_HTTP_REFUSED_BODY_DISCARD_MS`) have passed.
    This is a bounded resource an authenticated caller can consume: about
    64 MiB of reading and up to 30 seconds of one connection for each refused
    request. In the programmatic unauthenticated loopback mode every caller
    that passes the `Host` and `Origin` checks is in this position. A write
    pipelined behind the refused body is never dispatched, and malformed
    framing ends the connection without a second response.
  - The same holds when the listener ends the connection of an admitted caller
    behind its last response, a timeout, a pipelined request or bytes that are no
    request, or for a shutdown: it ends its own side and drops what still arrives
    until the caller closes, so a receipt that was written is not lost to a reset.
    The bounds are those of the refused body and are spent once for each
    connection, and a shutdown waits at most 10 seconds. `mcp-server/README.md`
    ("The end of a connection") lists when a receipt can still be lost.
  - If it did not, nothing is discarded. Its body is not read or waited for
    and the connection closes as soon as the answer has left, whether or not
    the caller closes its side. The answer of a caller that does not read does
    not leave: that caller keeps its connection until it leaves or a shutdown
    closes it. If a request that is still arriving fails or runs out of time,
    the connection closes at most 30 seconds later.
  - Once the route matches and `Host` is well-formed, a declared
    `Content-Length` over the limit is answered `413` whatever the allowed
    hostnames, `Origin` and authentication checks say. A request with no
    bearer, a wrong bearer or a foreign `Host` or `Origin` therefore also
    receives `413`, and the configured limit can be learned without the
    token. Those checks still run on its headers, which means a programmatic
    `tokenVerifier` is called for a declared over-limit request that carries a
    well-formed bearer; its answer decides only whether the body is discarded.

  This bounded discard is the only wait of its kind: a connection whose last
  served request was not authenticated gets none, whatever was answered.
  (`mcp-server/test/http-body-limit.test.mjs`,
  `mcp-server/test/formal-http.test.mjs`)
- Rejections are fixed strings. Responses, the startup line and errors never
  contain the token or the API key, and every response is `no-store`.
- Shutdown waits up to 10 seconds for in-flight requests, and for admitted
  callers to close their connections, so a dispatched write can return its
  receipt and its caller can read it. A connection that was not admitted extends
  the wait only for a request that was being served when the shutdown began,
  until the answer to it has left.

Operator responsibilities:

- The listener is plain HTTP. For any non-loopback use, terminate TLS in a
  reverse proxy that forwards the original `Host`, and restrict network access
  to it. Without TLS the token and workspace data are readable on the network.
- There is no rate limiting, connection cap or lockout after failed tokens.
  Apply those at the proxy or firewall. Because there is no connection cap,
  the per-connection discard bound above is not a bound on the whole listener:
  a token holder can open many connections at once, and a caller without a token
  can keep one open by sending requests and reading none of the answers.
- Any local process or user that can read the token and reach the port has the
  startup scopes. On a shared machine prefer stdio.
- A client that disconnects after a write was dispatched, or a write still
  running when the shutdown grace period ends, leaves an unknown outcome with
  no delivered receipt. A client that has not read a receipt when that period
  ends can lose it. Read the target back before another write.

## Supported surfaces

Security fixes target the current `main`. There is no long-term support branch.
See `docs/threat-model.md` for trust boundaries and `docs/compatibility.md` for
the supported toolchain and deprecation policy.
