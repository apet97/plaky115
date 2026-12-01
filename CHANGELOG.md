# Changelog

All notable user-visible changes are recorded here. The project follows
semantic versioning from `0.2.0` onward.

## [2.0.0] - unreleased

A major release. Several request bodies that earlier versions sent are now
refused before any request, some TypeScript types changed, the CLI reports API
failures with new exit statuses, and the MCP server speaks another protocol
revision with changed tools. Read "Breaking changes" before upgrading from 1.x;
`docs/compatibility-inventory.md` lists what stays and how to migrate an MCP
client.

### Breaking changes

SDK (`plaky115`):

- A 2xx status the contract does not document is an error for a write
  (`PlakyUnexpectedStatusError`), because it does not say whether the write was
  applied. It used to be returned as a success. The CLI exits 4 and an MCP tool
  returns an ambiguous receipt.
- Field builders: `linkField` returns `{url, displayText}`, the name the API
  reads, and takes `text` as another name for it, where it used to return
  `{url, text}`. Without a text it shows the URL, because the API refuses an
  object without one. `dateField` and `timelineField` refuse, with a
  `TypeError`, what the API refuses: a date without a time, a date-time without
  a zone, the offset form `+0200`, an offset of 16 hours or more, a fraction of
  more than nine digits, and an end before its start. `personField` refuses a
  selector without a valid ID or a non-empty email or title, and `linkField` a
  blank `url`. `timelineField`, `personField` and `linkField` build their value
  from the members their types name and no others.
- `readItemExportChunk` and `iterateItemExportChunks` with `format: "csv"`
  always write the 17 documented item columns other than `fields`, empty where
  an item states none, before one column per board field. They used to write
  only the keys the first items stated.
- `client.items.updateField` requires `value` in its body, and
  `client.items.overrideSubscriptions` and its plan normalizer require both
  `userIds` and `teamIds`. The types make them required and a missing one
  throws a `TypeError` before any request, in a dry run too. The live API
  clears the field or removes every subscriber when the property is omitted;
  pass `null` or `[]` to do that on purpose.
- A JSON request body or dry-run plan is rejected with a `TypeError` before
  any request when JSON would send part of it as `null`: `NaN`, `Infinity`, an
  invalid `Date`, or `undefined`, a function or a symbol as an array element
  (sparse-array holes included). `bulkUpdateItems` reports such an update as
  failed and unattempted. A body nested a few thousand levels deep is rejected
  with a `RangeError`.
- Text that is not well-formed Unicode (an unpaired surrogate) is refused
  before any request, on reads as well as writes: in a JSON body or dry-run
  plan (string values and property names), a raw string body, a request path,
  a query name or value, and an upload or rename file name. The surfaces used
  to disagree on what reached the API. An upload `contentType` with a character
  outside printable ASCII is refused instead of being sent as
  `application/octet-stream`. A `Blob` built with such a type has none, and is
  sent as `application/octet-stream` as before. An upload plan and an MCP upload
  preview state the media type in lower case, as a `Blob` carries it.
- `users.list` refuses repeated `emails` and a `status` or `type` the contract
  does not list with a `RangeError`. A read answered with a 2xx status the
  contract does not document, and a create answered without a canonical ID,
  throw instead of returning the body.
- A write method takes a plain object as its body: a class instance, or a
  `JSON.rawJSON` value as the whole body, is refused with a `TypeError`.
- `headers` must be a `Headers`, a list of pairs or an object. A string, a
  number or a pair that is no list is refused with a `TypeError` that does not
  quote it. Every own property of an object is read, once, as a header.
- `JSON.stringify` of a `PlakyApiError` leaves out `url`, `headers` and `body`,
  which stay readable as properties.
- Response types accept values the contract does not list. `UserShape.status`,
  `ShortUserShape.type`, a board field's `type` and the enums inside field
  configurations are typed as the known values or any other string, so an
  exhaustive `switch` needs a default branch.
- `problem.family` is `"domain"` for Plaky's
  `{errorCode, errorLabel, message, status}` error body, and `"validation"`
  now requires `violations`. `NormalizedProblemFamily` gains the member.
- `ItemShape.deleted`, `ItemFileShape.description` and a comment's `updatedAt`
  admit `null`, as the live API returns them. `BoardShape.defaultValues` and
  `UserShape.details` are typed. `TeamShape.members` and the `size` and
  `uploadedBy` of a file may be exact decimal strings.
- Errors no longer keep a `cause` that carries unchecked values: page and array
  contract errors drop it, and a cause that quotes a credential or holds
  object-valued properties is replaced by a redacted copy. `requestId` is
  redacted.
- `.` and `..` are rejected as upload and rename file names, and an inherited
  `Content-Type` header is ignored on multipart uploads.
- `client.options.apiKey` is a provider function, also for a client configured
  with a string, so the key does not appear when the client, a resource or an
  options object is inspected, logged, serialized, cloned or spread. Call it to
  read the key. The declared type is unchanged.
- Every promise-returning method reports an invalid ID or other pre-network
  refusal as a rejection. Thirteen methods, among them `items.get`,
  `spaces.get`, `boards.get` and `client.request`, used to throw
  synchronously, so a `.catch()` handler never ran.
- Binary data (a typed array, `DataView`, `Buffer`, `SharedArrayBuffer`, `Blob`
  or `File`, at the root or nested) is refused as a JSON body instead of being
  sent as an object of numbered keys or as `{}`. A root `ArrayBuffer` or `Blob`
  passed to `client.request` is still sent as raw bytes.
- An object that JSON sends as `{}` although it holds something is refused as
  well: a `Map`, `Set`, `WeakMap`, `RegExp`, `Error`, `Promise` or stream, an
  instance whose state is private, and the like, at the root or nested, in a
  dry-run plan too. A stream that is the whole body of `client.request` is
  still sent as its bytes. A property whose value is `undefined`, a function or a
  symbol is still left out, as JSON leaves it out.
- A header that HTTP cannot carry (a control character, or a character above
  U+00FF) is refused with a `TypeError` that does not quote its value, after
  the request interceptor and before fetch is called. It used to fail inside
  fetch, after the write had been reported as started.
- `idempotencyKey` must be printable ASCII (U+0020 to U+007E), not blank, and
  without spaces around it, which HTTP would drop.
  Any other value, an empty string included, is refused with a `TypeError`
  that does not quote it, before the interceptor and before any request, in a
  dry run too. The same rule applies to an `Idempotency-Key` given through
  `headers`, where a blank value removes the header, and to one set by a request
  interceptor. Other characters used to reach the wire as single Latin-1 bytes.

CLI (`plaky115`):

- Exit status `3` means the API request failed with no write left in doubt.
  Exit status `4` means a write was started and its outcome is unconfirmed.
  Both were `1` before; `1` remains for usage, validation, configuration and
  local I/O errors. On macOS and Linux, exit status `141` means the reader of
  stdout closed it and no write was sent.
- `items-bulk-update` reports the worst outcome among its entries: `4` when any
  entry is ambiguous, `3` when the API rejected at least one and none is
  ambiguous, `1` when an entry was invalid or the run was cancelled between
  entries. It used to exit `0` whatever became of them. A status of `1` or `3`
  does not mean nothing was written; the report rows say which entries
  completed. A row's `status` is `completed`, `failed`, `ambiguous`,
  `unattempted` or `dry-run`; it used to be `updated`, `error`, `invalid`,
  `not-run` or `dry-run`.
- `items-bulk-update` refuses an entry with a property other than `spaceId`,
  `boardId`, `itemId` and `body`, which it used to ignore.
- Raw commands check `--body` before any request: required properties, the type
  of a required string and its length counted in code points, int64 IDs, arrays
  of IDs, and the upload file-name rule for a renamed file. What an optional
  property holds is otherwise left to the API.
  `raw update-item-field` requires `value` and `raw override-subscriptions`
  requires both arrays. `items-bulk-update` checks its whole input file before
  the first write, and a curated `--dry-run` fails exactly as execution would.
- Integer flags accept only canonical decimal digits (`0x10`, `+5`, `1e3` and
  `05` are refused). Raw commands refuse an undocumented `expand` value and a
  `page` or `pageSize` outside the documented `int32` range before sending. A
  `--max-retries` outside 0 to 10 is refused by every command, where a dry run
  and a command that sends nothing used to accept it.
- A JSON body, a bulk-update entry or a flag value that is not well-formed
  Unicode (an unpaired surrogate escape or invalid UTF-8) is refused before
  any request with exit status 1. It used to be sent with U+FFFD or as
  percent-encoded bytes. `--idempotency-key` and the upload `--content-type`
  accept printable ASCII only, and a header value with a control character
  fails before dispatch with exit status 1.
- A JSON number outside the range of a double (`1e400`, `-1e999`) in a body
  or bulk-update entry is refused before any request, as the SDK and MCP
  refuse it. The API accepted `{"value":1e400}` for a number field on
  2026-11-29 and then answered a read of that item and later field writes to
  it with HTTP 500; `docs/api-behavior.md` records the observation.
- An empty value of a flag that can be repeated (`--emails ""`, `--expand ""`,
  `--user-id ""`) is refused, so a quoted unset shell variable cannot stand for
  "no filter" or "no subscribers". An empty value of a text flag is refused as
  well, where it used to be read as "not given": `--idempotency-key`,
  `--filename`, `--content-type`, `--ranking`, `--server-url`, `--timeout`,
  `--user-agent`, `find --query` and `doctor --api-key` among them. `find`
  checks `--page`, `--page-index` and `--limit` for every `--type`.
- A flag value that is the name of a flag of the same command is refused. In
  `items-create-simple --title $UNSET --dry-run` the title used to become
  `--dry-run` and the write was sent. A blank `--idempotency-key` or
  `--user-agent`, or one with spaces around it, is refused too: HTTP would
  carry an empty header, or drop the spaces.
- The upload `--content-type` is sent with every parameter in the order and
  with the value given. Parameters used to be sorted, requoted or dropped. A
  value that is not `type/subtype` with `;name=value` parameters (`text`,
  `attachment`, `text/plain;`) is refused.
- `raw list-users` refuses a repeated `--emails` value. `find --type item` reads
  pages of 100 items, so a `nextPage` from 1.0.14, which read up to 200, names
  another position.
- `items-export --format csv` always prints the 17 documented item columns,
  empty where an item states none, and one column per board field. It used to
  print only the keys some item stated. The output matches SDK `exportItems`
  byte for byte on the shapes `scripts/lib/cross-surface-csv-parity.mjs`
  compares.
- `plaky115 raw <unknown>` fails with `unknown command` instead of printing
  help with exit status 0.
- `--file` refuses a FIFO or other non-regular path, and `.` or `..` as an
  upload file name.
- Both installers refuse an existing target that is a symbolic link or no
  regular file, where `install.sh` used to replace it.
- The Windows installer `install.ps1` requires PowerShell 7.2 or later. Windows
  PowerShell 5.1 is refused before anything is downloaded or replaced.

MCP (`plaky115-mcp`):

- The server speaks protocol revision `2026-07-28` only. A client that knows
  earlier revisions alone cannot connect.
- `plaky_execute_workflow` is removed. Use `plaky_execute_read_workflow` for
  reads and `plaky_execute_mutation_workflow`, which previews unless
  `dryRun: false`, for writes.
- `plaky_workspace_context` no longer repeats its result under `value`; read
  `data`.
- `plaky_update_item_field` requires `value` and `plaky_override_subscriptions`
  requires `userIds` and `teamIds`. Subscriber arrays must hold int64 IDs, a
  renamed file `name` follows the upload file-name rule (at most 255 UTF-8
  bytes), and a JSON number that overflows to `Infinity` (such as `1e999`) is
  refused by write tools before any request.
- Tool annotations follow the MCP definitions. `destructiveHint` is `true` for
  13 of the 17 writes and `false` only for the four that add a record.
  `idempotentHint` is `false` for `plaky_move_item_to_group` and
  `plaky_update_item_comment`, whose repeats were observed to change `ranking`
  and `updatedAt`. The destructive scope and the confirmation requirement
  still cover the same six operations.
- A tool refuses a body with an own `__proto__` key instead of sending it
  without that key, and refuses a body integer outside the safe-integer range
  (including integer-valued doubles such as `1e21`) instead of sending a
  rounded value. Send a decimal string where the API accepts one.
- `plaky_create_item` refuses a `groupId` that is no ID, the comment tools an
  empty `text`, `plaky_upload_item_file` the names `.` and `..`, and
  `plaky_find` a `limit` above 1000. An input the schema of a read tool
  or of `plaky_plan_mutation` refuses is answered with plain text and no
  structured `error`. A write tool answers with both, and with its receipts.
- A mode and scope selection that mounts no tool (`--mode curated` without
  `--scope read`, or `--scope destructive` alone) is a usage error, on the
  command line and in `buildServer`, `createPlakyHttpHandler` and
  `startPlakyHttpServer`. It used to start a server with an empty tool list.
- The bundled skills are served only with curated tools, not in
  `--mode generated`.

### Added

- Cover all 35 public Plaky operations (18 GETs and 17 writes): move items
  between groups, read or replace subscribers, set initial user and team
  subscribers at creation, and include `DEPENDENCY` attribute scheduling types.
- MCP: an authenticated, stateless Streamable HTTP transport
  (`plaky115-mcp --transport http`). It binds to loopback by default, requires
  `PLAKY115_MCP_HTTP_TOKEN` or a programmatic `tokenVerifier`, checks `Host`
  and `Origin`, serves one request at a time on each connection (a pipelined
  request gets HTTP 400 and is never dispatched), and on shutdown waits up to 10
  seconds for in-flight requests and for admitted callers to close, so a
  dispatched write can return its receipt; `mcp-server/README.md` ("The end of a
  connection") lists when one is lost. `--max-body-bytes <num>` sets the request body limit (1 to
  36700160 bytes, default 4194304).
- SDK `describeFields`, CLI `fields-list` and the MCP read workflow
  `boards.describe` state, for each field of a board, whether it can be written,
  what it accepts, an example and its options. `dateField` and `timelineField`
  take a `Date`.
- MCP: the read workflow `items.get` returns one item with its field values, and
  `plaky_find` searches users and teams.
- SDK `requestsPerMinute` and CLI `--requests-per-minute` space requests evenly,
  retries included. Neither is on by default.
- CLI: `commands` describes every command as JSON, with its effect, the API
  operations it calls, its flags and the exit statuses, without a key or a
  request. `skill` prints an agent skill. `doctor` names the source of the key,
  `doctor --check` tries it with one read, and `--format json` prints the report
  as JSON. Shell completion completes the values of a flag with a fixed set.
- CLI: `items-bulk-update` also reads one JSON object per line.
- The description of every operation with a JSON body names the properties of
  that body.
- `docs/recipes.md` has tasks that take more than one command.
- MCP: the workflow tools share one definition of an entity reference. The tool
  list of the default mode is 28 KB where it was 63 KB without that, and a test
  holds each mode to a size budget.
- MCP: two bundled SEP-2640 skills, and read-only `plaky://docs/*` resources.
- MCP: `includeRaw: true` on the 22 raw tools that compact their result adds
  the full API payload, bounded at 128 KiB.
- MCP: an API tool error carries the Plaky `label` and up to 8 bounded
  `violations`.
- CLI: the `--json` error envelope adds `attempted` and `mayHaveCommitted` once
  a write was started, `code`, `label` and up to 100 `violations` from the
  API's error body, and `continuation` for a truncated `items-export`. For an
  incomplete bulk update it always carries `incomplete`, `total`, `attempted`
  and `mayHaveCommitted`, and the report prints an invalid `itemId` as given.
- One `description` per operation in the contract reaches the operation
  metadata, the raw MCP tool description, raw CLI long help and the bundled
  docs index. It states what a caller must know before a write, such as a
  cascade or a value that clears data.
- The operation metadata names body properties that are arrays of int64 IDs
  (`request.idArrayProperties`) and stored file names
  (`request.fileNameProperties`); the raw MCP and raw CLI generators enforce
  both, and each stops on a `request` descriptor key that is not classified
  for it in `scripts/lib/codegen-common.mjs`.
- `docs/api-behavior.md` labels every statement as documented, observed live
  (with its date), toolkit policy or unverified, and records the observed
  write repeats behind each `idempotentHint`.
- `npm run live:sweep` exercises field, comment and reaction writes on the API,
  SDK, CLI and MCP surfaces, and a curated dry run followed by one explicit
  execution on the SDK, CLI and MCP surfaces.

### Changed

- Migrate MCP to `@modelcontextprotocol/server@2.4.0` and native Zod 4; remove
  Bun and the MCP v1 dependencies. Expose 6 curated and 35 raw tools (41
  total).
- Widen response fields in the OpenAPI 3.1 overlay where the documented
  contract is narrower than the API (`UserDetails.*`,
  `ItemAttributeDefinition.description`,
  `NumberConfiguration.customUnitValue`, a file's `description`, a comment's
  `updatedAt`), accept `DEPENDENCY` as an item field type, and narrow
  discriminated attribute definitions. `docs/api-behavior.md` states which of
  these were observed live.
- Build the SDK and MCP with TypeScript `7.0.2` on Node.js, bump Go to
  `1.26.11` (clearing all Go stdlib and npm audit vulnerabilities), retry
  transient GETs in the Go CLI, protect CSV headers and string cells, and
  require PowerShell `7.2+` for atomic Windows binary replacement with
  verified backup recovery.
- SDK: every optional input accepts an explicit `undefined` under
  `exactOptionalPropertyTypes`, and the published declarations resolve in a
  Node-only TypeScript project without the DOM library.
- `plaky115-mcp --help` prints usage and exits 0 even beside an invalid flag.
- CLI: an uploaded file's name is written as `filename="…"` in UTF-8, the form
  `fetch` writes, instead of `filename*=`. Both spellings stored the same name
  when probed on 2026-11-29; the three surfaces now send the same bytes.
- CLI: under `--json` every stderr line is one JSON object, including the
  `--api-key` deprecation warning. The flag stays deprecated in 2.0.0 and will
  be removed in a later major release.
- Split npm OIDC release publication into isolated build and publish jobs.

### Fixed

- Bind MCP mutation receipts to the transport dispatch boundary (delivering
  completed receipts on raw success, classifying oversized HTTP 400 as definite
  failure, validating canonical created IDs, and binding upload plans by digest
  with canonical executable plan inputs).
- Reject SDK interceptor HTTP method rewrites pre-dispatch (`PlakyReadOnlyError`
  / `PlakyError`), surface undocumented write statuses (such as HTTP 202) as
  `PlakyUnexpectedStatusError` / Go `*UnexpectedStatusError`, suppress reflected
  signed download URLs on transport/decode errors, redact `PlakyApiError`
  serialization, and support resumable CSV `csvSchema` continuation.
- MCP: the HTTP listener answers `TRACE` with 405 and `Allow: POST` instead of
  500, and answers an error in the body of the request it belongs to.
- MCP HTTP: a caller that is still uploading reads the status it is refused
  with: `413` for a body over the limit, `415` for a media type and `405` for
  a method. Before, most attempts ended in a connection reset. For an admitted
  caller the listener discards up to 64 MiB of the remaining body for up to 30
  seconds before closing. A request refused before admission (Host, Origin or
  bearer token) is still closed at once, with none of its body read.
- MCP HTTP: a programmatic `tokenVerifier` that never settles no longer holds
  its request, or a shutdown, after the caller disconnects, and one that throws
  can no longer end the process when the caller then disconnects.
- MCP: judging a tool body for exactness takes time and memory linear in the
  body. A body inside the size limit could take seconds or exhaust the heap. At
  most eight bad elements of an input array are reported, where an issue for
  each could exhaust the heap as well.
- MCP HTTP: an admitted caller that still sends behind the response of a write
  can read that response. The connection used to be reset, which could discard
  the receipt of a completed write. The listener now ends its side and discards
  what still arrives, at most 64 MiB for at most 30 seconds. A shutdown ends
  every connection in the same way, inside its 10 seconds. `mcp-server/README.md`
  lists the cases in which the response can still be lost.
- MCP HTTP: the connection of a caller that was not admitted closes once the
  listener's answer has left, also when the caller keeps its own side open.
- MCP HTTP: a caller that disconnects is noticed whatever bytes it sent after
  its request, so a write it had not waited for is not dispatched afterwards.
- MCP: when `items.updateFields` or `items.bulkUpdate` stops on a Plaky API
  error, the tool error carries that error's `status`, `code`, `label` and
  bounded `violations`. Receipts are unchanged.
- MCP: a raw tool accepts `null` in an optional response array, so a completed
  write is no longer reported as ambiguous without its ID; the `outputSchema`
  of 11 tools allows `null` there.
- The metadata generator rejects an unknown `x-plaky115-*` extension or an
  unknown key inside one, and the metadata loader enforces the method-bound
  scope, hint and confirmation rules and the 35-operation inventory. It also
  stops on a parameter keyword, a keyword or composed shape of a request body,
  or a second request media type, that the metadata does not carry, instead of
  dropping it. The six operations with
  the destructive scope and the two MCP hint sets are pinned by tests.
- The CLI generator stops on a parameter keyword the generated Go would not
  enforce and enforces a required query parameter; both generators stop on a
  parameter outside path and query or with an unsupported `style` or `explode`.
  The generated CLI sends an optional parameter given as `""` or `0` where its
  schema admits the value; no current operation has one.
- CLI: `--file -` uploads honour cancellation and timeouts while reading
  stdin; `--json` errors keep the JSON envelope when argument parsing fails
  first; `find --type item` matches integer field values of one million or
  more; `items-export` counts pages read toward its 10,000-page valve, so
  `--page` can resume beyond page 10,000; a response that a curated command
  cannot use, such as a list entry that is no object, exits `3`. A space whose
  ID `workspace-map` cannot use exits `1`.
- CLI: a command whose result or report cannot be written states by its exit
  status and error whether a write was sent and may have been applied. A reader
  that closed stdout used to end the process by SIGPIPE before it could. A write
  answered with `null` in an optional array is a completed write.
- SDK: a number given through `JSON.rawJSON`, or by a `toJSON` that returns one,
  is sent with its digits, and headers given as iterators that can be read only
  once reach the request. Judging an upload media type takes time linear in its
  length.
- SDK, MCP: an upload media type with spaces before the `;` of a parameter
  (`text/plain ; charset=utf-8`) is accepted and sent as
  `text/plain;charset=utf-8`.
- The PowerShell installer tests archive entry names for a NUL character. The
  earlier check looked for the two characters `\0`, so it refused an entry
  such as `tools\0.9` and let a real NUL through.

### Security

- The configured API key is redacted by exact value, whatever its shape, in
  SDK errors and diagnostics, MCP tool results and CLI error output: trimmed,
  at least 8 characters, matched as written and as JSON escapes it, before the
  `plk_` pattern. Structured data is redacted as decoded values, so an ID that
  merely contains the digits of a digits-only key stays exact in mutation
  receipts and plan inputs; a value equal to the key is replaced.
  `security/plaky-api-key-grammar.md` states the rule and
  `test/fixtures/security/plaky-configured-key-cases.json` holds both toolkits
  to the same cases.
- CLI: no error or report row prints a key the run was given, by flag, by either
  environment variable or on a stdin that was read, accepted or not, also
  when the error precedes the reading of the flags. An error that precedes the
  key announced by `--api-key-stdin` waits at most one second for it. If no line
  of it was read, the error leaves out the arguments of at least 8 characters that
  `cli/README.md` names. Once the CLI has its key, and so after every request, no
  error or report row reads stdin for one or takes an argument for one, however it
  is spelled. The rule covers keys of at least 8 characters.
- SDK: an invalid API key and rejected response bodies stay out of error
  messages, stacks and `util.inspect` output.
- SDK: a request's own errors and request ID are redacted with its key however
  many keys the process has seen. The context-free `redact` and `redactRecord`
  functions know the 64 most recently used keys. `redactRecord` accepts
  `keepNames` and `keepValues` for a caller's own constants.
- SDK: each write guard judges the one serialization that is sent, so a getter
  or `toJSON` cannot pass the check with one body and send another.
- SDK, MCP: a configured key that equals one of the toolkit's own constants (a
  word of the tool result envelope such as `receipts` or `completed`, an
  operation ID, a target-ID property name, an error class name or one of the
  server's own error codes) no longer hides the outcome of a write or turns
  that field of a receipt into the redaction marker. Target-ID values,
  messages and API error codes are still redacted.
- An `Idempotency-Key` header is passed through but never generated, and the
  help and docs state that Plaky does not deduplicate on it: two requests with
  one key created two comments on 2026-11-29. Writes stay single-attempt.

### Verification

- Add TLA+/TLC 2.19 formal verification models (`MutationReceipts` and
  `InstallerReplacement`) wired into `npm run verify:formal` and
  `npm run verify`: 14 invariants, each with negative controls that must
  violate it, and coupled traces that run the same cases against the SDK, the
  MCP server and both installers. `MutationReceipts` also covers MCP HTTP
  admission, a second request on one connection, client disconnect and
  delivery of the result to the wire. The results are bounded model checking,
  not a proof of the implementation.
- Several `npm run verify:formal` runs can share a machine: each model-checker
  run has its own Java temp directory and the trace stage holds a lock.
- `npm run examples:check` type-checks the SDK examples and README code
  blocks, and `npm run package:consumer-smoke` compiles a strict consumer
  under `node16`, `nodenext` and `bundler` resolution, with
  `exactOptionalPropertyTypes` and without the DOM library.
- A cross-surface parity test holds raw MCP and the raw CLI to the same accept
  or reject decision and the same JSON text for each probed body. Every
  difference is a declared class with a reason and a pinned row list, the test
  fails on an undeclared one, and `cli/README.md` lists the classes.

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

[2.0.0]: https://github.com/apet97/plaky115/releases/tag/v2.0.0
[1.0.14]: https://github.com/apet97/plaky115/releases/tag/v1.0.14
[1.0.13]: https://github.com/apet97/plaky115/releases/tag/v1.0.13
[1.0.1]: https://github.com/apet97/plaky115/releases/tag/v1.0.1
[1.0.0]: https://github.com/apet97/plaky115/releases/tag/v1.0.0
[0.2.0]: https://github.com/apet97/plaky115/releases/tag/v0.2.0
