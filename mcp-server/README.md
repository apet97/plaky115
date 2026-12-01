# plaky115-mcp

[![npm](https://img.shields.io/npm/v/plaky115-mcp)](https://www.npmjs.com/package/plaky115-mcp)
[![Node.js >=22.12](https://img.shields.io/badge/node-%3E%3D22.12-339933?logo=node.js&logoColor=white)](package.json)
[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Unofficial local MCP server for the Plaky public API. It ships a small curated
tool surface for agents plus optional raw tools for one-to-one API operations.
Not affiliated with, endorsed by, or sponsored by Plaky or CAKE.com.

## Run

```bash
export PLAKY115_API_KEY=...
npx --yes plaky115-mcp
```

Requires Node.js `>=22.12`.

Real Plaky workspaces are account-prefixed. If the default `https://api.plaky.com`
host does not route for your workspace, set `PLAKY115_BASE_URL` or pass
`--server-url` to `https://<account>.api.plaky.com`. The precedence is
`--server-url` > `PLAKY115_BASE_URL` > the SDK default. An invalid explicit
origin fails closed; it never falls back to the generic host.

Use `--mode curated`, `--mode generated`, or `--mode all` to choose the tool
surface. Use repeated `--scope read`, `--scope write`, or `--scope destructive`
flags to mount the required behavior surface. When omitted, mode defaults to `curated` and scope defaults to `read`;
typos and unknown arguments exit with a usage error instead of broadening
access. A literal `--help` argument prints usage and exits 0 before any other
argument is checked; it reads no credential and starts no transport.

A mode and scope selection that mounts no tool is also a usage error (exit 2,
before any credential is read), not a server with an empty tool list. Every
curated tool requires `read`, so `--mode curated` without `--scope read` is
refused; `generated` and `all` are refused with `--scope destructive` alone,
because the destructive raw tools also require `write`. The message names the
scope to add, for example `Mode curated with scope write mounts no tools; add
the read scope.` The programmatic `buildServer`, `createPlakyHttpHandler` and
`startPlakyHttpServer` throw the same `UsageError` for such a selection,
including an empty `scopes` array.

Request the prior broad surface explicitly:

```bash
mcp --mode all --scope read --scope write --scope destructive
```

The server uses `@modelcontextprotocol/server@2.4.0` and native Zod 4. Use a
client supporting protocol revision `2026-07-28`. Browse read-only local
documentation at `plaky://docs/index` and follow the listed entry URIs.

## Curated Tools

- `plaky_search_docs`
- `plaky_workspace_context`
- `plaky_find`
- `plaky_plan_mutation`
- `plaky_execute_read_workflow`
- `plaky_execute_mutation_workflow`

With all scopes, `--mode all` exposes 41 tools (6 curated and 35 raw).

`plaky_find` searches spaces, boards, items, groups, users and teams. The read
workflows are `workspace.map`, `boards.describe`, `items.search`, `items.get`,
`items.getSubscriptions`, `comments.thread`, and `export.items`. They run under
the default read scope. `boards.describe` returns the groups of a board and, for
each field, its key, type, options, an example and what a write accepts, and
`items.get` returns one item with its field values.

The tool list is kept small for clients that load every definition: at most
32 KiB in curated mode with the read scope, 48 KiB with every scope, 60 KiB in
generated mode and 104 KiB in all (`test/tool-selection.test.mjs`).

The mutation workflows are `items.create`, `items.updateFields`, `items.bulkUpdate`,
`items.moveToGroup`, `items.overrideSubscriptions`, `comments.add`,
`itemGroups.create`, `itemGroups.update`, `itemFiles.upload`, and `itemFiles.update`.
They resolve targets and return a plan by default. Set `dryRun: false` to write.
`plaky_plan_mutation` separates human-readable `preview` fields from canonical
executable `input` values, and upload plans bind execution to the decoded byte
count and SHA-256 digest without echoing base64. Subscriber replacement requires explicit
`userIds` and `teamIds` arrays. Its plan shows additions and removals, and execution
requires destructive scope. Bulk updates accept up to 100 distinct items.
Every raw and curated mutation binds receipts to the transport dispatch boundary:
completed writes carry exact target IDs, oversized HTTP 400 responses classify
as definite rejections, and unexpected 2xx statuses (such as HTTP 202) or
post-dispatch transport uncertainties report ambiguous, non-retryable receipts.

A tool argument string or property name that is not well-formed Unicode is
refused before any Plaky request; JSON can carry such an unpaired surrogate as
an escape like `"\ud800"`. A raw or curated mutation fails in preflight with
`attempted: false` and a `failed` receipt, `plaky_plan_mutation` returns an
error instead of a plan, and a read returns an error.

A tool also refuses a JSON value that this server could not send as it was
written. The check covers the `body` of every raw tool that takes a JSON body
and the `input` of `plaky_plan_mutation`, `plaky_execute_read_workflow` and
`plaky_execute_mutation_workflow`, at any depth:

- An own property named `__proto__`. Copying a parsed object drops that key,
  so the body would be sent without it. `constructor`, `toString` and other
  ordinary names are sent as given.
- An integer outside the safe-integer range, that is, beyond
  `9007199254740991` in magnitude. The JSON parser has already rounded it, so
  the digits the caller wrote are gone. Every double at or beyond 2^53 is
  integer-valued, so `1e21` is refused too. The error says the integer cannot
  be carried exactly through JSON in this server and to send it as a decimal
  string where the API accepts one. A safe integer and a decimal string are
  sent as given.

A fraction or a number with an exponent is sent as the double the JSON parser
read, which is the number given when a double holds it (`0.1`, `1.50` as `1.5`).
Digits beyond a double are dropped by the parser before a tool sees the value
(`0.12345678901234567890123` arrives as `0.12345678901234568`, `1e-400` as `0`),
and the tool cannot tell that they were there: send such a number as a decimal
string where the API accepts one.

Each finding is a validation error that names its path, such as
`body.__proto__` or `input.updates.0.body.Estimate`. The outcome is the same
as for an unpaired surrogate: a mutation fails in preflight with
`attempted: false` and a `failed` receipt, `plaky_plan_mutation` returns an
error instead of a plan, a read workflow returns an error, and no Plaky
request is made.

When the client supplies a progress token, bounded item scans and bulk updates
emit throttled progress notifications. Cancellation aborts in-flight reads and
prevents later writes from being scheduled; completed writes are never retried.
Without a progress token, no notification is sent.

Curated responses are compact by default. Pass `includeRaw: true` when a client
needs the original Plaky API payload; raw inclusion has its own byte bound and
is omitted when it would exceed that bound. Workspace context returns bounded
`data`, `complete`, and `truncated` fields.
Export responses contain one bounded chunk and expose a continuation cursor
(plus `csvSchema` for CSV exports) when more items remain. Pass both back to
resume with the original column layout. A CSV export has the seventeen columns
of an item response other than `fields`, followed by one column for each board
field, which is the layout of the SDK's chunk readers and of the CLI's
`items-export`.

Ordinary tool results include redacted JSON text in `content[0].text` and the
same machine-readable object in `structuredContent`. Bounded export results use
a short summary in `content[0].text`; the bounded chunk is available in
`structuredContent`. Known Plaky API failures are returned as tool errors with
`isError: true` and structured error details, so clients can recover from 404s,
rate limits, and validation errors without treating them as MCP protocol
failures. An API error carries, on `error`, the HTTP `status` and, when the
API sent them, the numeric Plaky `code`, the Plaky error `label` (for example
`INVALID_ARGUMENT`) and, for a validation failure, up to eight `violations`
with the `fieldName` and `message` to fix. A problem-details body has neither
`code`, `label` nor `violations`, so only `status` is present.

A bulk workflow (`items.updateFields` or `items.bulkUpdate`) stops at its first
failed write. Its error keeps `category: "plaky"` and
`name: "PlakyPartialMutationError"`, and when a Plaky API error stopped it,
`error.status`, `error.code`, `error.label` and `error.violations` are that
API error's values, with the same bounds as above. They describe the one entry
of `error.receipts` whose `status` is `failed` or `ambiguous`: entries before
it are `completed`, entries after it are `planned` and were not sent. A receipt
itself carries only the error `name` and `message`.

## Raw Tools

Raw tools are available in `generated` and `all` modes. They are named from the
operation metadata and keep the API-shaped request payloads. Prefer curated
tools for discovery, planning, and agent workflows; use raw tools for exact API
coverage. Raw tools also register conservative `outputSchema` definitions; void
delete operations return `{ "ok": true }` receipts.

Where the API contract declares an optional array in a response, the raw tool
accepts `null` there as it accepts absence, and its `outputSchema` publishes
the property as an array or `null`. Eleven raw tools have such a property:
`fields` on `plaky_create_item`, `plaky_get_item`, `plaky_update_item_field`,
`plaky_update_item_fields` and `plaky_move_item_to_group`; `reactions` and
`replies` on `plaky_create_item_comment` and `plaky_update_item_comment`;
`fields` and `groups` on `plaky_get_board`; `boards` on `plaky_get_space`;
`members` on `plaky_get_team`; and `users` and `teams` on
`plaky_get_subscriptions`. A write whose response has `null` in one of them is
reported `completed` with its target IDs, not as an ambiguous receipt. A
response without its created ID, or with a value there that is neither an
array nor `null`, is still reported `ambiguous`.

Raw results are compact by default. An item carries `id`, `title`, `group`,
`archived` and `deleted`, a board carries field and group counts, and a comment
omits `updatedAt`, reactions and replies. The 22 raw tools whose result is
compacted accept `includeRaw: true` with the same contract as the curated
tools: `raw` holds the original API payload when it fits 128 KiB, and the
result has `rawOmitted: true` when it does not.

- `plaky_get_item`, `plaky_list_items` and `plaky_list_subitems` return each
  item's `fields`. Add `expand: ["fields"]` for expanded option, user and team
  objects.
- `plaky_get_board` returns the field definitions and groups.
- A write such as `plaky_update_item_field` returns the stored record beside
  its receipts, which are the same with or without the flag.
- When a list returns `rawOmitted: true`, repeat it with a smaller `pageSize`.

The download-link tool, the tools that return only a receipt, and the tools
that already return the full payload (users, teams, subscribers and reactions)
reject the key. The raw payload passes through the same redaction, exact
`int64` handling and 1 MiB result limit as every other result, and an error
never includes it.

For item moves and subscriptions, use `plaky_move_item_to_group`,
`plaky_get_subscriptions` and `plaky_override_subscriptions`. The replacement
tool requires write and destructive scopes.

The Item Group raw tools are `plaky_list_item_groups`,
`plaky_get_item_group`, `plaky_create_item_group`,
`plaky_update_item_group`, `plaky_archive_item_group`, and
`plaky_delete_item_group`. The item-file tools are `plaky_list_item_files`,
`plaky_upload_item_file`, `plaky_get_item_file`,
`plaky_get_item_file_download`, `plaky_update_item_file`, and
`plaky_delete_item_file`.

`plaky_upload_item_file` accepts canonical `fileBase64`, `fileName`, and an
optional `contentType`; it never accepts an arbitrary local filesystem path.
Decoded content defaults to the 25 MiB limit. File names cannot contain path
traversal or path separators, and content is size-checked before decoding.
A rename through `plaky_update_item_file` follows the same file-name rule: a
dot segment, a slash or backslash, a control character, or a `name` over 255
UTF-8 bytes is rejected before any request.
`contentType` must be a media type (`type/subtype` with optional
`;name=value` parameters) in printable ASCII, U+0020 to U+007E, once
the spaces around it are trimmed. A JavaScript Blob carries it and lower-cases
all of it, the value of a parameter included, and an upload plan states it so. Any other character, such as the `é` in
`text/plain; name="café"`, is refused in preflight as an invalid media type
(`code: "invalid-media-type"`, `path: "contentType"`, `attempted: false`)
instead of being uploaded as `application/octet-stream`; the `itemFiles.upload`
workflow applies the same rule.
The limit is configurable only up to the 25 MiB hard ceiling. File listing
returns the documented structured `data` envelope.
The download tool returns a short-lived signed URL only in the requested result;
the server does not follow, persist, or log it.

## HTTP transport

stdio is the default transport. `--transport http` serves the same tools,
resources and skills over the stateless Streamable HTTP binding of protocol
revision `2026-07-28`: one endpoint that accepts `POST`, a fresh server instance
per request, no session IDs and no 2025-era `initialize` handshake.

One process serves one Plaky API key, one mode and one scope set, all fixed at
startup. Every caller that presents the bearer token acts with that key and
those scopes. The transport has no OAuth, no per-caller identity or scopes, no
tenant separation and no TLS. See the
[HTTP trust boundary](https://github.com/apet97/plaky115/blob/main/SECURITY.md#mcp-http-transport).

```bash
export PLAKY115_API_KEY=...
export PLAKY115_MCP_HTTP_TOKEN="$(openssl rand -hex 32)"
npx --yes plaky115-mcp --transport http
```

After binding, the server writes one line to stderr with the endpoint URL, mode
and scopes. Neither the token nor the API key appears in it.

```text
http://127.0.0.1:3115/mcp mode=curated scopes=read
```

### Flags and environment

HTTP flags are rejected with a usage error (exit 2) unless `--transport http`
is present. A missing, short or malformed token, or a token equal to the API
key, stops startup with exit 1 before the port is bound.

| Flag or variable | Default | Behavior |
| --- | --- | --- |
| `--transport stdio\|http` | `stdio` | Selects the transport. Any other value is a usage error. |
| `--host <addr>` | `127.0.0.1` | Bind address. Anything other than `127.0.0.1`, `::1` or `localhost` is a remote bind. |
| `--port <num>` | `3115` | Integer from 0 to 65535. `0` picks a free port, shown in the startup line. |
| `--path <path>` | `/mcp` | Absolute, already-normalized endpoint path without query, fragment, backslash, whitespace or `..`. |
| `--allowed-host <hostname>` | `localhost`, `127.0.0.1`, `[::1]` | Repeatable. Hostnames accepted in the `Host` header; the port is ignored. Passing the flag replaces the defaults. |
| `--allowed-origin <origin>` | `localhost`, `127.0.0.1`, `[::1]` | Repeatable. Accepted `Origin` values. Passing the flag replaces the defaults. |
| `--allow-remote-bind` | off | Required, with `--allowed-host` and a 32-character token, for a remote bind. |
| `--max-body-bytes <num>` | `4194304` | Request body limit in bytes. A plain decimal integer from 1 to `36700160`; anything else is a usage error before the port is bound. |
| `PLAKY115_MCP_HTTP_TOKEN` | none (required) | Shared bearer secret. At least 16 printable ASCII characters with no space or comma, and different from the API key. |

The command line always uses the static bearer token and the `auto` response
mode. The token verifier, unauthenticated loopback mode and response mode are
options of the programmatic API only.

### Request checks

Each request passes these checks in order. A failure answers immediately with
the status shown and a `{"error":"..."}` JSON body; later steps answer with
JSON-RPC errors.

1. The request target must equal the endpoint path exactly. A query string, a
   trailing slash or any other path returns `404`.
2. `Host` must be present and well-formed, otherwise `403`.
3. A declared `Content-Length` above the body limit returns `413`. `TRACE`
   returns `405`. `GET` or `HEAD` with a body returns `400`. For the `413`,
   checks 4 to 6 still run on the headers, without reading the body, and decide
   only whether the rest of the upload is discarded (see refusals during an
   upload below).
4. `Host` must name an allowed hostname, otherwise `403`. This is the
   DNS-rebinding defense.
5. `Origin`, when present, must be a serialized `http` or `https` origin
   (`scheme://host[:port]`), otherwise `403`. An entry written as a full origin
   matches that exact scheme, host and port. An entry written as a bare
   hostname matches any scheme and port on that host, so the defaults accept a
   page served from any local port. `null` and browser-extension origins are
   always refused. A request without `Origin` proceeds.
6. `Authorization: Bearer <token>` must carry the configured token, otherwise
   `401` with `WWW-Authenticate: Bearer`. The comparison is constant-time over
   SHA-256 digests. Repeated `Authorization` headers are refused.
7. The MCP handler then requires `POST` (`405` with `Allow: POST` otherwise),
   `Content-Type: application/json` (`415`), a body within the limit (`413`),
   valid JSON (`400`), protocol revision `2026-07-28` (`400`) and the
   `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers matching the
   body (`400`). The `405` and the `415` are decided from the headers, before
   any of the body is read, and the `413` as soon as the body passes the
   limit. Every other answer of this step comes after the whole body has
   arrived.

A connection serves one request at a time. A request that arrives before the
previous response on its connection has finished (HTTP/1.1 pipelining) is
refused ahead of these checks with `400` and `Connection: close`, and nothing
is dispatched for it.

Every response carries `Cache-Control: no-store`,
`X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. No CORS
headers are sent and a preflight `OPTIONS` without the token gets `401`, so
browser JavaScript on another origin cannot complete an authenticated call,
even from an allowed origin. The `Origin` allowlist only refuses requests; it
does not grant browser access.

### Remote bind

Binding to anything other than `127.0.0.1`, `::1` or `localhost` fails at
startup unless all of the following hold: `--allow-remote-bind` is set, at
least one `--allowed-host` names the hostname clients will send, and the token
has at least 32 characters. The listener speaks plain HTTP. Put a
TLS-terminating reverse proxy in front of it and forward the original `Host`;
without one the bearer token and all workspace data cross the network in
clear text. The server applies no rate limit and no connection cap.

```bash
npx --yes plaky115-mcp --transport http --host 0.0.0.0 \
  --allow-remote-bind --allowed-host mcp.example.internal
```

### Responses, limits and lifecycle

- **Response mode.** In `auto` a request is answered with one JSON object
  unless the tool emits a notification first (for example progress), in which
  case the response is an SSE stream that ends with the result. `sse` always
  streams. `json` never streams and drops progress notifications.
- **Body limit.** A request body may not exceed 4 MiB (`4194304` bytes) by
  default. `--max-body-bytes` and the programmatic `maxRequestBodySize` accept
  1 byte to 35 MiB (`36700160`). The limit is enforced while the body arrives,
  before anything is parsed or dispatched; an oversized chunked body returns
  `413` and no Plaky request.
- **Refusals during an upload.** A refusal that does not need the body is
  sent at once with `Connection: close`, usually while the caller is still
  uploading. For a request that passed the `Host`, `Origin` and authentication
  checks these are the `413` for a body over the limit, the `415` for a media
  type other than JSON and the `405` for a method other than `POST`. The
  listener then keeps the connection open and reads and drops the rest of the
  body, without buffering it, so the caller can read the response. It ends
  the connection when the body ends or the caller closes, after dropping
  64 MiB (`67108864` bytes), or after 30 seconds, whichever comes first.
  Within those bounds a client reads the status whether the body was declared
  or chunked. Beyond them the connection closes under the upload: a client
  that reads while it sends already has the response, and one that reads only
  after sending sees a broken pipe or a connection reset.
- **What a refused caller can still cost.** After such a refusal an admitted
  caller can make the listener read and drop at most 64 MiB, for at most 30
  seconds, on that one connection. Nothing in those bytes is parsed, buffered
  or dispatched, and a request pipelined behind the body is refused. With the
  static token or a `tokenVerifier` an admitted caller is one that presented
  an accepted bearer. In the programmatic unauthenticated loopback mode it is
  any caller with an allowed `Host` and `Origin`. A request refused before it
  is authenticated gets no such wait under any status: the `404`, the `403`
  and the `401` of checks 1 to 6, the `405` for `TRACE`, the `400` for a `GET`
  or `HEAD` with a body, the `417` for an unsupported `Expect`, and the `413`
  of a caller that fails the `Host`, `Origin` or authentication check. None of
  its body is read, the connection closes at once, and a client still
  uploading may see a reset instead of the response. A programmatic
  `tokenVerifier` is called for a request with a declared over-limit body, to
  make this decision.
- **Uploads.** Base64 grows content by one third, so the 4 MiB default admits
  a decoded upload of about 3 MiB. Raise the limit for larger files: a 25 MiB
  upload is `34952536` base64 characters plus the JSON-RPC envelope, which
  fits `--max-body-bytes 36700160`.
- **Timeouts.** Request headers must arrive within 15 seconds and the whole
  request within 120 seconds. Idle keep-alive connections close after 5
  seconds.
- **Pipelining.** Keep-alive reuse works when each request follows the
  previous response. A pipelined request is refused and its body discarded;
  the connection closes after the earlier response, so a dispatched write
  still returns its receipt. Malformed input behind a fully received request
  gets no answer of its own; the connection closes after that request's
  response. A pipelined `CONNECT` drops the connection at once and counts as a
  cancellation.
- **The end of a connection.** A connection that is closed while its caller
  still sends is reset, and the reset discards a response the caller has not
  read. Whenever the listener ends the connection of an admitted caller, it
  therefore ends its own side first and drops what still arrives until the
  caller closes. The 64 MiB and the 30 seconds bound this together with the
  rest of a refused body. A caller reads the response of a write behind
  whatever it sends, except:
  - when it sends more, or for longer, than these bounds before it reads;
  - when the last request the listener served on the connection was not
    admitted, or was still being read when the connection ended, whatever
    bearer it carried. That connection closes as soon as what was written to it
    has left;
  - when it sends a `CONNECT`;
  - when a shutdown reaches its 10 seconds before it reads.
  Any other connection closes as soon as what was written to it has left. A
  caller that reads none of it keeps its connection, with or without a bearer,
  until it leaves or a shutdown closes it. If a request that is still arriving
  fails or runs out of time, the connection closes at most 30 seconds later.
- **Cancellation.** Closing the connection before the response completes
  cancels that request. An in-flight Plaky read is aborted and a write that
  has not been dispatched is not sent. A write that was already dispatched
  has an unknown outcome and its receipt cannot be delivered; read the target
  back before trying again.
- **Shutdown.** On the first `SIGINT` or `SIGTERM` the server stops accepting
  connections and ends every open one as described above: at once when no
  request is in flight on it, and otherwise behind the response. A request
  whose headers have not arrived by then is not served. The server waits up to
  10 seconds for requests in flight and for admitted callers to close, so a
  dispatched write still returns its receipt. It ends an open
  `subscriptions/listen` stream as soon as no other request is in flight. It
  waits for a connection that was not admitted only while a request that was
  being served on it when the shutdown began has no answer that has left.
  Requests still running at the deadline are aborted, with the same unknown
  outcome as a cancelled write. Repeating the same signal terminates the process
  immediately.

### Programmatic use

The package entry point exports the same transport for embedding in a Node.js
process. `apiKey`, `mode` and `scopes` are required, and exactly one
authentication option must be set.

```js
import { startPlakyHttpServer } from "plaky115-mcp";

const server = await startPlakyHttpServer({
  apiKey: process.env.PLAKY115_API_KEY,
  authToken: process.env.PLAKY115_MCP_HTTP_TOKEN,
  mode: "curated",
  scopes: ["read"],
});
console.error(server.url);
process.once("SIGTERM", () => void server.close());
```

`startPlakyHttpServer(options)` resolves to `{ url, host, port, path, close }`
and applies every check and limit above. `createPlakyHttpHandler(options)`
returns `{ fetch, close }`, a `(request: Request) => Promise<Response>` handler
for a listener you run yourself. The handler validates the `Host` header it is
given but cannot see the bind address, the transport timeouts, the discard of
a refused upload or shutdown, so those remain the caller's responsibility.

| Option | Applies to | Meaning |
| --- | --- | --- |
| `apiKey`, `mode`, `scopes`, `serverURL` | both | The same values as the command line. |
| `path`, `allowedHostnames`, `allowedOrigins` | both | As `--path`, `--allowed-host` and `--allowed-origin`. An IPv6 entry in `allowedHostnames` may be given with or without brackets. |
| `authToken` | both | Static bearer secret with the `PLAKY115_MCP_HTTP_TOKEN` rules. |
| `tokenVerifier(token, request)` | both | Async callback returning an `AuthInfo` object to accept the bearer or `undefined` to refuse it. A thrown error is a `401`. |
| `allowUnauthenticatedLocalhost` | both | `true` disables authentication. Accepted only with loopback allowed hostnames and refused for a remote bind. |
| `maxRequestBodySize`, `responseMode` | both | See the limits above. Defaults are `4194304` and `"auto"`. |
| `host`, `port`, `allowRemoteBind` | server | As `--host`, `--port` and `--allow-remote-bind`. A remote bind accepts `tokenVerifier` or an `authToken` of 32 characters or more. |

Setting none or more than one of `authToken`, `tokenVerifier` and
`allowUnauthenticatedLocalhost` throws before any listener exists.

`tokenVerifier` authenticates and nothing more. The `scopes` in the `AuthInfo`
it returns neither narrow nor widen the tools: every accepted bearer gets the
startup `scopes`. Unauthenticated mode relies on the `Host` check, which stops
a browser but not a direct client that forges the header, so use it only on a
listener bound to loopback.

The listener sets no deadline of its own for `tokenVerifier`. While it is
pending the caller gets no answer and nothing is dispatched. `request.signal`
aborts when the caller disconnects, and from then on the verifier's answer is
no longer awaited: the request ends refused and is not held until shutdown. A
request that has fully arrived stays open until the verifier settles or the
caller disconnects, so a verifier should always settle.

`DEFAULT_MCP_HTTP_MAX_BODY_BYTES`, `MAX_MCP_HTTP_BODY_BYTES` and
`MCP_HTTP_SHUTDOWN_GRACE_MS` export the limits above.

## Skills

In `curated` and `all` modes the server implements the SEP-2640 skills
extension (`io.modelcontextprotocol/skills`) on both transports. It serves two
static skills bundled with the package; they contain no workspace data.

| Skill | Manifest | Reference file |
| --- | --- | --- |
| `plaky-workspace-discovery` | `skill://plaky115/plaky-workspace-discovery/SKILL.md` | `references/workflows.md` |
| `plaky-safe-mutations` | `skill://plaky115/plaky-safe-mutations/SKILL.md` | `references/receipts.md` |

The discovery skill covers `plaky_workspace_context`, `plaky_find`, the read
workflows, cursors and identifier rules. The mutation skill covers
`plaky_plan_mutation`, the dry-run default, required scopes, upload digests and
how to read receipts after a partial or ambiguous result. Listings carry a
five-minute public cache hint, and each file is published with its size and
SHA-256 digest. `generated` mode mounts none of the curated tools the skills
name, so it does not advertise the extension. Skills are not filtered by scope:
at the default `read` scope the mutation skill is still served,
`plaky_plan_mutation` is mounted and `plaky_execute_mutation_workflow` is not.

## License

MIT — see the bundled `LICENSE` file.

## See Also

- [Repository README](https://github.com/apet97/plaky115#readme)
- [SECURITY.md](https://github.com/apet97/plaky115/blob/main/SECURITY.md) — API-key handling and the destructive-operation model
- [docs/install-snippets.md](https://github.com/apet97/plaky115/blob/main/docs/install-snippets.md) — Claude Desktop, Claude Code, and Cursor config
- [examples/mcp/](https://github.com/apet97/plaky115/tree/main/examples/mcp) — MCP host config and recipes
