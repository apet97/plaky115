# Plaky API behavior

The accepted public contract covers 35 operations (18 GETs and 17 writes).
This page separates what the contract says, what was seen on the live API, and
what this toolkit does on its own.

## Evidence classes

Every statement below carries one of these tags.

| Tag | Meaning |
| --- | --- |
| `[documented]` | Stated by the accepted [OpenAPI contract](../api-1.yaml). |
| `[live 2026-11-29]` | Observed on the live API on 2026-11-29 against a sacrificial board. Only statuses, API error labels and value shapes were recorded, and for fixed test strings chosen by the probe, the stored code points. |
| `[live June 2026]` | Observed during the June 2026 workspace sweep and not observed again since, unless a second tag says so. No receipt for that sweep is tracked in this repository. |
| `[inferred]` | Follows from documented or observed behavior but was not itself documented or observed. |
| `[not exposed]` | The contract declares no such operation, parameter or guarantee. |
| `[unsupported]` | The live API rejects the request and says the feature is not available through the public API. |
| `[toolkit]` | Behavior of the SDK, CLI or MCP server, not of the Plaky API. The backing test is named where one exists; where none is named, no tracked test asserts the statement. |
| `[unverified]` | No contract clause, tracked test or live observation supports the statement. |

Statements that only a live result can settle are collected under
[Open evidence gaps](#open-evidence-gaps).

## Where the API differs from the contract

Observed on 2026-11-29. The toolkit does not yet reconcile every item; each row
says what it does today. With the three response corrections below in the
overlay, every success response of 34 operations validated against the
contract; `archiveItemGroup` was exercised separately. `[live 2026-11-29]`

| Operation | Contract | Live API | Toolkit today |
| --- | --- | --- | --- |
| `createItemGroup` | Only `title` is required. `[documented]` | `{title}` and `{title, ranking}` return HTTP 500 `INTERNAL_SERVER_ERROR`, and no group was created. `{title, color}` returns 201 with a server-assigned `ranking`. `[live 2026-11-29]` | SDK, raw CLI and raw MCP require `color` before dispatch. `[toolkit]` (`scripts/test-overlay-application.rb`, `sdk/test/mutation-plans.test.mjs`) |
| `updateItemGroup` | `title` and `ranking` are required. `[documented]` | `{title}` returns 400 `INVALID_ARGUMENT`. `{title, ranking}` returns HTTP 500. `{title, color, ranking}` returns 200. `[live 2026-11-29]` | SDK, raw CLI and raw MCP require `title`, `ranking` and `color` before dispatch. `[toolkit]` |
| `updateItemField` | The body has no required property. `[documented]` | `{}` returns 200 and clears the value. Omitting `value` equals `{"value": null}`. `[live 2026-11-29]` | Toolkit policy on every surface, stricter than the API, because the live API clears the field for a body without `value` and a mistyped body would do that silently. The overlay requires `value`, so raw MCP, raw CLI and the generated Go client reject a body without it before dispatch. `client.items.updateField` rejects with a `TypeError` before any request when the one serialization of the body that would be sent has no own top-level `value` (`body.value is required; pass { value: null } to clear the field`). Curated MCP has no single-field workflow: `items.updateFields` sends a map of field key to value. `{"value": null}` is still sent and is the explicit way to clear. `[toolkit]` (`scripts/test-overlay-application.rb`, `mcp-server/test/raw-tools.test.mjs`, `sdk/test/client.test.mjs`) |
| `updateItemField` | A 200 response returns the updated item. `[documented]` | `{"value":1e400}` on a `NUMBER` field returned 200. A `GET` of that item with `expand=fields` and four later field writes to it then returned HTTP 500; deleting the item returned 200. `[live 2026-11-29]` | No surface sends a number that no double holds. See [Numbers a double cannot hold](#numbers-a-double-cannot-hold). `[toolkit]` |
| `overrideSubscriptions` | Neither array is required. `[documented]` | An omitted array behaves as an empty array. `{}` returns 200 and removes every subscriber. `[live 2026-11-29]` | Toolkit policy on every surface, stricter than the API, because the live API reads an omitted array as empty and removes those subscribers. The overlay requires `userIds` and `teamIds`, so raw MCP, raw CLI and the generated Go client reject a body missing either before dispatch. `client.items.overrideSubscriptions` rejects with a `TypeError`, and the synchronous `normalizeOverrideSubscriptionsPlan` throws one, when either is absent or `undefined`, in a dry run too. The curated MCP workflow requires both arrays, and the curated CLI command always sends both and needs `--clear` to send two empty ones. Explicit empty arrays are still sent and remove every subscriber. `[toolkit]` (`scripts/test-overlay-application.rb`, `mcp-server/test/raw-tools.test.mjs`, `mcp-server/test/protocol.test.mjs`, `cli/internal/cli/item_workflows_test.go`, `sdk/test/client.test.mjs`) |
| `deleteItemGroup` | "Delete item group", with no stated effect on its items. `[documented]` | Deleting a group deletes the items in it. A second delete returns 400 `ITEM_GROUP_ALREADY_DELETED`, not 404. `[live 2026-11-29]` | Requires the destructive scope on MCP and `--confirm` on the raw CLI. The raw MCP tool description, raw CLI help and the docs-index entry state the cascade. `[toolkit]` (`scripts/test-operation-metadata-v2.rb`, `mcp-server/test/raw-tools.test.mjs`, `scripts/test-codegen-cli-v2.mjs`) |
| `createItemComment`, `updateItemComment` | `text` is required with no minimum length. `[documented]` | Empty `text` returns 200 on create and on update, where the stored content has length 0 and `updatedAt` is set. Whitespace-only `text` returns 200 on update. Missing `text` returns 400 on create. `[live 2026-11-29]` | Toolkit policy, stricter than the API: the overlay sets `minLength: 1`, so the SDK, raw MCP and the raw CLI reject empty `text` on create and update before dispatch. `[toolkit]` (`mcp-server/test/protocol.test.mjs`, `scripts/test-cross-surface-parity.mjs`) |
| Item responses | `ItemFieldResponse.type` lists nine field types and omits `DEPENDENCY`. `[documented]` | Items on a board with a dependency field report `fields[*].type: "DEPENDENCY"`. `[live 2026-11-29]` | The overlay adds `DEPENDENCY` to the item-side enum. `[toolkit]` (`scripts/test-overlay-application.rb`, `scripts/test-live-read-sweep.mjs`) |
| File responses | `ItemFileResponse.description` is a non-nullable string. `[documented]` | A file uploaded without a description returns `description: null`. `[live 2026-11-29]` | The overlay widens it to `[string, "null"]`. `[toolkit]` (`scripts/test-overlay-application.rb`, `scripts/test-live-read-sweep.mjs`) |
| Comment responses | `CommentResponse.updatedAt` is a non-nullable string. `[documented]` | A comment or reply that was never edited returns `updatedAt: null`. `[live 2026-11-29]` | The overlay widens it to `[string, "null"]`. `[toolkit]` (`scripts/test-overlay-application.rb`, `scripts/test-live-read-sweep.mjs`) |
| Any write | No `Idempotency-Key` header. `[not exposed]` | The server ignores the header. Two `createItemComment` requests with one key created two comments. `[live 2026-11-29]` | See [Retries and idempotency keys](#retries-and-idempotency-keys). |

The contract limits the item group `title` and the file `name` to between 1
and 255 characters (`minLength`, `maxLength`). `[documented]` Raw MCP and the
raw CLI check both before dispatch and count the length in Unicode code
points, so an astral-plane character counts once on each surface (Zod 4 and
Go `utf8.RuneCountInString`). Raw MCP and the raw CLI also hold a renamed file `name` to the upload
file-name rule, which allows at most 255 UTF-8 bytes. `[toolkit]`
(`scripts/test-cross-surface-parity.mjs`)

The same check refuses a body the surface could not send as it was written:
a string or property name that is not well-formed Unicode, and a number
outside the range of a double. Both are refused before any request on the SDK, raw and
curated MCP and the CLI, and neither is repaired. See
[Text that is not well-formed Unicode](#text-that-is-not-well-formed-unicode)
and [Numbers a double cannot hold](#numbers-a-double-cannot-hold). `[toolkit]`
(`scripts/test-cross-surface-parity.mjs` for the raw CLI and raw MCP; the two
sections name the tests of the other surfaces)

## Item groups and subscribers

| Operation | Route relative to an item | Behavior |
| --- | --- | --- |
| `moveItemToGroup` | `PATCH /group` | Send `{"itemGroupId":321}` to append the item to a group on its board. Returns the updated item. `[documented]` Every call returns 200 and gives the item a new `ranking`, also when it is already in that group. An unknown group returns 400 `INVALID_ARGUMENT`. `[live 2026-11-29]` |
| `getSubscriptions` | `GET /subscriptions` | Returns active subscribers grouped into `users` and `teams`. `[documented]` User entries are `{id, email, name, type}` and team entries are `{id, title, allUsersTeam}`. `[live 2026-11-29]` |
| `overrideSubscriptions` | `PUT /subscriptions` | Replaces all subscribers. `[documented]` Send the full desired `userIds` and `teamIds` arrays. `{"userIds":[],"teamIds":[]}` returned 200 and a read-back showed no users and no teams, from one user and one team and again from one user; repeating the same body returned 200 with the same result. `[live 2026-11-29]` Success has an empty body. `[documented]` `[live 2026-11-29]` An unknown user ID returns 400. `[live 2026-11-29]` |

On create, `ItemCreateRequest` accepts `subscribedUserIds` and
`subscribedTeamIds`. Omitting `subscribedUserIds` uses the creator and
template defaults. `[documented]` With the field omitted the creator was
subscribed, and with `[]` nobody was. `[live 2026-11-29]` An explicit empty
array is transmitted as supplied. `[toolkit]` (`sdk/test/client.test.mjs`,
`mcp-server/test/protocol.test.mjs`)

Archiving and deleting a group are different operations. `[documented]` After
`archiveItemGroup` the group returns 404 `ITEM_GROUP_NOT_FOUND`, is no longer
listed, a second archive returns 400 `ITEM_GROUP_ALREADY_ARCHIVED`, and an
update returns 403 `FORBIDDEN`. An archived group can still be deleted:
`deleteItemGroup` on it returned 200, and a second delete returned 400
`ITEM_GROUP_ALREADY_DELETED`, as it does for a group that was never archived.
`[live 2026-11-29]` The contract has no unarchive operation. `[not exposed]`
Archived and deleted groups are both absent from the list and from
`getItemGroup`, so the public API gives no way to tell them apart or to
confirm physical removal other than the second-delete answer. `[inferred]`

`moveItemToGroup` is not a no-op when repeated. Every call returned 200 and
changed the item's `ranking`, including a move to the group the item was
already in and a second and third repeat of the same call. Nothing else on the
item changed on a repeat, compared with `expand=fields` and
`expand=subscriptions`; a move to another group changed `group` and `ranking`.
The response body equalled a read-back. `[live 2026-11-29]` The operation
repositions the item on every call, so the toolkit marks the raw MCP tool
`idempotentHint: false` and its description says so. `[toolkit]`
(`scripts/test-operation-metadata-v2.rb`, `mcp-server/test/raw-tools.test.mjs`)

For `createItemGroup`, `color: "#3366ff"` was accepted, `"#36F"` returned 400
`INVALID_ARGUMENT`, and `"red"` returned 201 with a stored colour that differed
from the request. `[live 2026-11-29]` The SDK accepts only a six-digit RGB
hexadecimal colour. `[toolkit]` No tracked test asserts the six-digit rule;
`sdk/test/mutation-plans.test.mjs` covers the missing-colour case.

## Field permissions

`[documented]` for this whole section, from the contract's "Field permissions"
text. None of it has been observed live; doing so needs a second user.

On eligible plans, a board owner can restrict field visibility and editing to
selected users or teams. Plaky also enforces workspace, role and board access.

| Caller access | Read | Create | Update |
| --- | --- | --- | --- |
| Hidden field | Item values and board field definitions are omitted. | A field key or name in the body returns 400, as for an unknown field. | The same body error applies. A field key in the URL returns 404. |
| Visible, read-only field | The caller can read the field. | Plaky ignores the supplied value and applies the board default, if any. | Plaky returns a generic 400 without naming the restricted field. |

Filtering or sorting a search by a hidden field returns the same unknown-field
400. Hidden values are never validated. For a visible `DEPENDENCY` attribute,
`DependencyConfiguration.linkedAttributeKey` identifies the date or timeline
field used for scheduling. Its `mode` is `NONE`, `FLEXIBLE` or `STRICT`.

## Base URL and tenant host

- The SDK and CLI default to `https://api.plaky.com`. `[toolkit]` This is the
  only server the contract names. `[documented]`
- Real workspaces are account-prefixed, for example
  `https://<account>.api.plaky.com`. `[not exposed]` The account-prefixed host
  returned the same read results as the generic host. `[live 2026-11-29]`
- Set the host explicitly when the generic host does not route for your
  account. `[unverified]` No observation of the generic host failing to route
  is recorded.
  - SDK: `new PlakyClient({ apiKey, serverURL: "https://<account>.api.plaky.com" })`
  - CLI: `plaky115 --server-url https://<account>.api.plaky.com ...`
  - Live sweep: `PLAKY115_BASE_URL=https://<account>.api.plaky.com`
- The toolkit does not hardcode a tenant host as the default; deriving the host
  from the account is the caller's responsibility. `[toolkit]`

## Authentication

Every request must carry the `X-API-Key` header. `[documented]` A missing key,
an invalid key and a valid key sent as `Authorization: Bearer` all return 401
`MISSING_AUTHORIZATION`; only `X-API-Key` authenticates. `[live 2026-11-29]`

## Retries and idempotency keys

The SDK and Go CLI retry transient `GET` failures only. `POST`, `PUT`, `PATCH`, and
`DELETE` requests are attempted once, even when `maxRetries` and an explicit
idempotency key are present. `[toolkit]` (`sdk/test/idempotency.test.mjs`,
`sdk/test/retries.test.mjs`, `cli/internal/plakysdk/client_test.go`) Plaky's public contract does not document write
deduplication, so the SDK does not infer that a key makes a mutation safe to
repeat. `[not exposed]` The server did not deduplicate two writes that carried
the same key. `[live 2026-11-29]`

Resource methods do not generate or attach idempotency keys automatically. A
caller-supplied `params.idempotencyKey` takes precedence over the per-request
`options.idempotencyKey`; when neither is supplied, the header is omitted.
`newIdempotencyKey()` remains available for applications that want to create and
manage a stable request identifier explicitly. `[toolkit]`
(`sdk/test/idempotency.test.mjs`)

The SDK refuses an idempotency key that is blank, is not printable ASCII
(U+0020 to U+007E) or has spaces around it, before the request interceptor and any request, one that the
interceptor sets before fetch is called, and a header
that HTTP cannot carry before fetch is called, so neither is reported as a
write in doubt. A `Headers` object takes the spaces around a value off before the SDK reads it. `[toolkit]` (`sdk/test/idempotency.test.mjs`,
`sdk/test/client.test.mjs`, `sdk/test/formal-preflight.test.mjs`)

The CLI accepts an `--idempotency-key` of printable ASCII only (U+0020 to
U+007E) and refuses any other value before any request. The check runs
before the command itself, so before a `--dry-run` plan as well, though the
tests run it without `--dry-run`. It also refuses a blank `--idempotency-key`
or `--user-agent`, and one with spaces around it. It holds the upload `--content-type` to the SDK's rule: the
same characters, the type and the parameter names lower-cased, and every
parameter sent in the order and with the value given. `[toolkit]`
(`cli/internal/cli/flag_value_test.go`,
`cli/internal/cli/malformed_text_test.go`,
`cli/internal/plakydx/malformed_text_test.go`,
`cli/internal/plakysdk/text_test.go`) The SDK and the MCP server refuse an
upload media type with a character outside printable ASCII as well, and accept
spaces before the `;` of a parameter. They send the file as a JavaScript Blob,
which lower-cases the whole media type, the value of a parameter included
(`name="Report.PDF"` is sent as `name="report.pdf"`); the CLI keeps it.
`[toolkit]` (`sdk/test/item-files.test.mjs`,
`mcp-server/test/formal-results.test.mjs`,
`scripts/test-cross-surface-parity.mjs`)

### Repeating a write

Each write below was sent three times with identical arguments and read back
after every call. All three calls returned 200. Consecutive read-backs were
compared by their top-level properties. `[live 2026-11-29]`

| Operation | Sent three times | Changed in the read-back by the second and third call |
| --- | --- | --- |
| `updateItemGroup` | The same title, color and ranking | Nothing |
| `updateItemField` | The same value for a `STRING` field | Nothing, with the item read with `expand=fields` and `expand=subscriptions` |
| `updateItemFields` | The same map for a `STRING` field | Nothing |
| `overrideSubscriptions` | One user and one team | Nothing. A repeat of two empty arrays also changed nothing. |
| `replaceCommentReactions` | The same single reaction | Nothing |
| `updateItemFile` | The same name and description | Nothing; the signed download location was left out of the comparison |
| `updateItemComment` | The same text | `updatedAt`, on every call; no other property |

Only a `STRING` field was used for the two field updates. A repeated
`moveItemToGroup` changes the item's `ranking` on every call; see
[Item groups and subscribers](#item-groups-and-subscribers). A repeated delete
or archive is refused: 404 for an item, a comment and a file, 400
`ITEM_GROUP_ALREADY_DELETED` for a group, and 400
`ITEM_GROUP_ALREADY_ARCHIVED` for an archive. `[live 2026-11-29]` Each create
and each upload adds a record. `[documented]` Two `createItemComment` requests
created two comments. `[live 2026-11-29]`

The raw MCP `idempotentHint` follows these observations. It is `true` for a
write in two cases only: a repeat was observed to leave the read-back as the
first call left it, which is the six updates in the table that changed
nothing, or a repeat was observed to be refused because the resource was
already deleted or archived, which is the four deletes and the archive. It is
`false` for `updateItemComment`, for `moveItemToGroup`, and for the three
creates and the upload. The hint is advice to an MCP host; nothing in the
toolkit repeats a write because of it. `[toolkit]`
(`scripts/test-operation-metadata-v2.rb`, `mcp-server/test/raw-tools.test.mjs`)

The contract documents a limit of 200 requests per user per minute, answered
with 429. `[documented]` No 429 and no rate-limit or request-ID response header
was seen. `[live 2026-11-29]` A client with `requestsPerMinute` and a command with
`--requests-per-minute` space their requests evenly at that rate, retries
included. Neither has a default, and nothing is shared between processes.
`[toolkit]` (`sdk/test/pacing.test.mjs`, `cli/internal/plakysdk/pace_test.go`)

## Transport boundaries

`[toolkit]` for this whole section (`sdk/test/http.test.mjs`,
`sdk/test/interceptors.test.mjs`, `sdk/test/client.test.mjs`,
`cli/internal/plakysdk/client_test.go`, `mcp-server/test/server.test.mjs`).
The tests exercise explicit response limits and the Go 64 MiB ceiling; no
tracked test asserts the 16 MiB default or the SDK ceiling value.

Remote base URLs require HTTPS; only literal loopback hosts may use HTTP for
local development. Base URLs cannot contain credentials, a query, or a
fragment. Requests use manual/no redirect handling while carrying the API key,
and SDK request interceptors cannot change the configured origin or HTTP method
(`GET↔write` rewrites fail before dispatch with `PlakyReadOnlyError` or
`PlakyError`).

Buffered success and error bodies default to 16 MiB and reject limits above the
64 MiB hard ceiling. Streaming responses remain explicit and unbuffered.
Timeouts, retry counts, and response limits are validated before network I/O.
Undocumented 2xx write responses (for example HTTP `202`) throw
`PlakyUnexpectedStatusError` in the SDK and `*UnexpectedStatusError` in the Go
CLI rather than assuming completion; MCP records them as ambiguous,
non-retryable receipts. Sensitive download-link requests suppress error causes
and response bodies on HTTP or decode failures so reflected capability URLs are
never exposed.

All 17 writes returned the success status the contract documents.
`[live 2026-11-29]`

## Path identifiers

Numeric path IDs are `int64`. `[documented]` The largest `int64` returned 404, one above
it returned 400, and `abc`, `1e3` and `1.0` returned 400. `-1` and `0` returned
404. An ID with leading zeros returned the same item as the canonical ID.
`[live 2026-11-29]`

The toolkit accepts only canonical non-negative decimal IDs and rejects
everything else, including leading zeros, before dispatch. This is stricter
than the server. `[toolkit]` (`sdk/test/client.test.mjs`,
`cli/internal/plakysdk/client_test.go`)

In the SDK an invalid ID, like every other refusal made before the network,
arrives as a rejection: every client and resource method that returns a
promise is an async function and never throws synchronously, so a `.catch`
handler sees it. `iterate` returns its iterator at once and refuses only its
own page options synchronously; each read of an iterator made with an invalid
ID rejects. `withOptions` and `requestOptions` return a value at once.
`[toolkit]` (`sdk/test/rejections.test.mjs`)

## Error bodies

Three body shapes were seen. `[live 2026-11-29]` The contract defines only the
validation shape, and no operation references it. `[documented]`

| Shape | Keys | Seen for |
| --- | --- | --- |
| Domain | `errorCode` (number), `errorLabel`, `message`, `status` | 401 `MISSING_AUTHORIZATION`, 403 `FORBIDDEN`, 404 `ITEM_NOT_FOUND`, 400 `UNKNOWN_EXPAND_FIELD`, 400 `ILLEGAL_ATTRIBUTE_VALUE`, 400 `INVALID_PAGE_SIZE` (`listItems` and `listSubitems` only) and 500 `INTERNAL_SERVER_ERROR`, among others. |
| Validation | `errorCode`, `errorLabel`, `violations: [{fieldName, message}]`, with no `message` or `status` | 400 `INVALID_ARGUMENT` and 400 `INVALID_CONSTRAINT`. |
| Problem details | `detail`, `instance`, `status`, `title` | Non-numeric or out-of-range path IDs, a non-numeric `pageSize`, a `pageSize` above 1000 on the five paged lists other than `listItems` and `listSubitems`, a `page` or `pageSize` above the `int32` range, a zero-byte upload and unknown routes. |

The SDK reports the shape as `error.problem.family` on a `PlakyApiError`. It
tests the body in this order and takes the first match:

| `problem.family` | Body |
| --- | --- |
| `rfc7807` | Problem details: any of `detail`, `title`, `type` or `instance`. |
| `validation` | `violations` is present. The validation shape lands here. |
| `domain` | `errorCode` or `errorLabel` without `violations`. The domain shape lands here. |
| `legacy` | Only `message` or `error`. Not seen from the live API. |
| `unknown` | An empty or non-JSON body. |

`[toolkit]` (`sdk/test/http.test.mjs`: "each observed error body lands in its
own problem family" covers `domain`, `validation`, `rfc7807` and `unknown`)

MCP tool errors carry the HTTP status, the numeric `errorCode` as `code`, the
`errorLabel` as `label` and, for the validation shape, up to eight
`violations` reduced to `fieldName` and `message`, each redacted and
length-bounded. The problem-details shape has no label or violations, and the
download-link tool reports a fixed error with neither. `[toolkit]`
(`mcp-server/test/raw-tools.test.mjs`)

The Go CLI `--json` error envelope carries the same facts for an API error:
`status`, and for the domain and validation shapes the numeric `errorCode`
as `code` and the `errorLabel` as `label`. The validation shape adds up to
100 `violations` of `fieldName` and `message`, each redacted. The
problem-details shape adds none of the three. `[toolkit]`
(`cli/internal/cli/run_test.go`)

`items-bulk-update` continues past a failed entry and derives its exit status
and its `--json` envelope from its report rows, by the rule a single write
follows: 4 when any entry is `ambiguous`, 3 when the API rejected an entry and
none is ambiguous, 1 when an entry failed validation, the client could not be
set up or the run was cancelled between entries, and 0 when every entry
completed or for a `--dry-run`. The envelope has `category: "partial"` and
always states `attempted`, true when any entry's write was sent, and
`mayHaveCommitted`, true when any row is `ambiguous`. A status of 1 or 3 does
not mean that nothing was written. `[toolkit]`
(`cli/internal/cli/bulk_outcome_test.go`) The CLI guide holds the full table.

A curated MCP bulk workflow (`items.updateFields`, `items.bulkUpdate`) stops
at its first failure. When a Plaky API error stopped it, the tool error keeps
its own category, name and message and adds that error's `status`, `code`,
`label` and bounded `violations`, the same four values the raw tool reports
for the same reply; they describe the one receipt that is neither completed
nor planned. A batch stopped by a transport failure carries none of them.
`[toolkit]` (`mcp-server/test/workflow-api-errors.test.mjs`)

## Live-verified nullable wire fields

Live `GET` validation against a real workspace confirmed that Plaky returns
`null` for eight optional string fields that upstream `api-1.yaml` declares as
non-nullable strings: `[live June 2026]`

- `UserDetails`: `birthDay`, `location`, `mobilePhone`, `phone`, `title`, `workAnniversary`
- `ItemAttributeDefinition`: `description`
- `NumberConfiguration`: `customUnitValue`

`overlays/plaky115-dx.overlay.yaml` widens these eight properties to
`[string, "null"]` so schema validation (`npm run live:read`) and generated
TypeScript types match actual API payloads. `[toolkit]`

`CommentResponse.updatedAt` is `null` on a comment or reply that was never
edited and a date-time string after `updateItemComment`. `[live 2026-11-29]`
The overlay widens it to `[string, "null"]`. `[toolkit]`
(`scripts/test-overlay-application.rb`, `scripts/test-live-read-sweep.mjs`)

`ItemFileResponse.description` is `null` for a file uploaded without a
description, on `uploadItemFile`, `listItemFiles` and `getItemFile`, and a
string after `updateItemFile` sets one. `[live 2026-11-29]` The overlay widens
it to `[string, "null"]`. `[toolkit]` (`scripts/test-overlay-application.rb`,
`scripts/test-live-read-sweep.mjs`)

Unset `STRING`, `RICH_TEXT` and `DEPENDENCY` field values read as `null`.
`[live 2026-11-29]`

The overlay also widens twelve more response properties to accept `null`.
`[toolkit]` Eight of them were present and `null` on the wire:
`SpaceResponse.iconUrl`, `TeamResponse.iconUrl`, `BoardResponse.defaultValues`
and `folder`, and `ItemResponse.deletedAt`, `parent`, `subitems` and
`subscribedTeams`. `subitems` was `null` even with `subitemsBehaviour=EMBED`
on an item without subitems, and `subscribedTeams` was `null` with
`expand=subscriptions` on an item without team subscribers.
`[live 2026-11-29]`

The other four were not seen as `null`: `BoardResponse.defaultBoard` and
`description` and `ItemResponse.deleted` were non-null on the observed
workspace, and `ItemResponse.subscribedUsers` was an array. `[live 2026-11-29]`
Whether Plaky ever returns `null` for them is `[unverified]`.
`UserResponse.photoUrl`, which the overlay does not widen, was also non-null.
`[live 2026-11-29]`

Because the API spells an empty or absent array as `null` in the positions
above, a raw MCP tool accepts `null` wherever its response validation expects
an optional array, and its published `outputSchema` says so (an array or
`null`). The properties are `fields` on `createItem`, `getItem`,
`updateItemField`, `updateItemFields` and `moveItemToGroup`; `reactions` and
`replies` on `createItemComment` and `updateItemComment`; `fields` and `groups`
on `getBoard`; `boards` on `getSpace`; `members` on `getTeam`; and `users` and
`teams` on `getSubscriptions`. A write whose response has `null` there is
reported `completed` with its created ID. Before this rule the raw tool
returned an error with an `ambiguous` receipt and no ID for a write the API
had accepted. A response without the created ID, with a created ID that is not
an exact integer, or with a non-array, non-null value in one of these
positions is still `ambiguous`. `[toolkit]`
(`mcp-server/test/exact-body.test.mjs`, `scripts/test-codegen-mcp-v2.mjs`)
Whether Plaky returns `null` in any of these fifteen positions is
`[unverified]`.

## Pagination

The API is strictly page-based: the contract declares `page` and `pageSize`
and no other paging parameter. `[documented]`

- `page` is 1-indexed and list pages return `{ data, hasMore }`. `[documented]`
- `page` and `pageSize` are honored. `pageSize=2` returns 2 items with
  `hasMore: true`, and page 1 differs from page 2. `[live June 2026]` Paging by
  3 returned the same rows in the same order as one page, and a page beyond
  the end returned 200 with empty `data` and `hasMore: false`.
  `[live 2026-11-29]`
- `page` and `pageSize` must be at least 1; 0 or a negative value returns 400.
  `[live 2026-11-29]`
- `pageSize=1000` is the largest accepted value and `pageSize=1001` returns 400
  on all seven paged operations: `listSpaces`, `listBoards`, `listItemGroups`,
  `listItems`, `listSubitems`, `listTeams` and `listUsers`. The 400 body
  differs by operation. `listItems` and `listSubitems` answer with the domain
  shape `INVALID_PAGE_SIZE` (4000725, "Page size is bigger than maximum
  allowed"); the other five answer with the problem-details shape, which has no
  `errorCode` or `errorLabel`. `[live 2026-11-29]` The contract documents no
  maximum below `int32`. `[documented]`
- `pageSize=2147483648` or larger and `page=2147483648` return a 400 problem
  body. `page=2147483647` returns 200 with an empty page. `[live 2026-11-29]`
- `limit` is not a server parameter. `limit=2` returned the full result set
  (all 28 items), so the server ignored it. `[live June 2026]`
- `offset` is not a server parameter. `offset=2` returned the same first id as
  `offset=0`, so the server ignored it. `[live June 2026]`
- There is no ordering parameter, and the unknown parameters `limit`, `offset`
  and `sort` are ignored. `[live 2026-11-29]`

Raw CLI commands and raw MCP tools reject `page` or `pageSize` below 1 or above
the documented `int32` range before dispatch. `[toolkit]`
(`scripts/test-operation-metadata-v2.rb`,
`scripts/test-cross-surface-parity.mjs`) They do not enforce the observed
limit of 1000, because the contract does not state it; a larger `pageSize` is
sent and the API answers 400. The operation descriptions name the limit.
`[toolkit]` (`scripts/test-operation-metadata-v2.rb`)

The SDK iterators expose a `limit` option, but it is a client-side cap on the
total number of items yielded. It is not sent to the server. `[toolkit]`
(`sdk/test/pagination.test.mjs`) There is no server-side `offset`.
`[not exposed]`

```ts
// Walk pages; stop after 500 items client-side.
const items = await client.items.iterate({ spaceId, boardId, pageSize: 100, limit: 500 }).toArray();
```

### Page-count safety valve

`[toolkit]` (`cli/internal/cli/root_test.go` asserts the CLI cap; no tracked
test asserts the SDK cap.)

Both the SDK and the CLI cap an unbounded paging loop at the same number of
pages (`10000`) so a server that always reports `hasMore: true` cannot spin
forever. This is a safety valve, not an API contract, and it is not
configurable:

- SDK: `MAX_PAGES` in `sdk/src/runtime/pagination.ts` throws a `RangeError` when
  exceeded.
- CLI: `maxPaginationPages`, defined in `cli/internal/cli/items.go`, aborts
  with an error when exceeded.

### Bounded item search

`[toolkit]` (`sdk/test/workflows.test.mjs`)

`searchItemsDetailed(client, { space, board, query, limit })` defaults to a
200-item scan cap and returns `data`, `scanned`, `matched`, `complete`,
`truncated`, and an exact page/index `continuation` when more records remain.
`complete` and `truncated` are mutually exclusive. The deprecated
`searchItems()` wrapper preserves its array return for compatibility. CLI
`find --type item` uses the same default scan bound.

## Expand serialization

`expand` is declared `explode: false` in the spec. `[documented]` The API
accepts both forms and fully expands every listed relationship:

- comma form (spec-aligned): `?expand=group,createdBy` `[live June 2026]`
  `[live 2026-11-29]`
- repeated form: `?expand=group&expand=createdBy` `[live June 2026]`
  `[live 2026-11-29]`

The SDK serializes `expand` as the comma form. `[toolkit]`
(`scripts/test-cross-surface-parity.mjs`) When unexpanded, relationship
fields (for example `createdBy`, `board`, `space`, `group`) are numeric ids;
when expanded, `createdBy` becomes `{ id, email, name, type }`.
`[live June 2026]`

Item operations accept exactly seven expand values: `space`, `board`, `group`,
`createdBy`, `parent`, `subscriptions`, `fields` (`subscriptions` covers
subscribed users and teams). `[documented]` All seven work, and
`subscribedUsers`, `subscribedTeams`, `subitems`, `comments` and `files` each
return HTTP 400 `UNKNOWN_EXPAND_FIELD`. `[live 2026-11-29]` `ItemExpand`
mirrors this enum, and raw CLI commands and raw MCP tools reject other values
before dispatch. `[toolkit]` (`scripts/test-cross-surface-parity.mjs`) Subitem
objects are reachable via `items.listSubitems`. `[documented]`

An unexpanded `getSpace` returned `boards: []`. `[live 2026-11-29]`

## Server-side filters

`listUsers` accepts `emails` (array, repeated keys: `?emails=a&emails=b`),
`status`, and `type`; `listItems` accepts `boardViewId`, `parentId`, and
`subitemsBehaviour`. `[documented]` These are threaded through the SDK, the CLI
raw commands, and the MCP raw tools (`emails` is a repeatable `--emails` flag /
`z.array` input). `[toolkit]` (`scripts/test-cross-surface-parity.mjs`)
`?emails=<address>` narrows the user list to the match. `[live June 2026]`
`emails`, `status` and `type` filter as documented, and an invalid enum value
returns 400. `[live 2026-11-29]`

The two generated surfaces treat an empty entry of a list differently. The CLI
refuses an empty value of any flag that can be repeated (`--emails ""`,
`--expand ""`, `--user-id ""`), on raw and curated commands, before any
request and before a `--dry-run` plan, so a quoted unset shell variable cannot
stand for "no filter" or "no subscribers". An unquoted one leaves no argument,
and the CLI refuses the next flag as a value (`--title --dry-run`).
(`cli/internal/cli/flag_value_test.go`) The raw MCP tool accepts `emails: [""]`
and sends `emails=`. `[toolkit]` (`cli/internal/cli/repeated_flag_test.go`;
`scripts/test-cross-surface-parity.mjs`, row "listUsers emails with one empty
entry") What the API returns for `emails=` is `[unverified]`.

For `listItems`, the default and `INCLUDE` return subitems as top-level rows,
`EXCLUDE` omits them, and `EMBED` nests full objects under the parent's
`subitems`. `parentId` narrows the list to that parent's subitems. An invalid
`subitemsBehaviour` returns 400 and an unknown `boardViewId` returns 404.
A subitem of a subitem is rejected with 400 `INVALID_CONSTRAINT`.
`[live 2026-11-29]`

## Field values

`[live 2026-11-29]` for this whole section, on a board with `DATE_TIME`,
`PERSON`, `STATUS`, `TAG`, `LINK`, `NUMBER`, `TIMELINE`, `STRING`, `RICH_TEXT`
and `DEPENDENCY` fields. What the rows of `DATE_TIME`, `STATUS`, `TAG`, `LINK`
and `TIMELINE` say about spellings was observed again, in more forms, on
another workspace. `[live 2026-12-01]`

| Type | Accepted input | Stored value | `null` |
| --- | --- | --- | --- |
| `STRING` | A string, stored exactly, including the empty string and a 70,000-character value; an unpaired surrogate escape is the one exception seen, and is stored as `?` (see [Text that is not well-formed Unicode](#text-that-is-not-well-formed-unicode)). A number or boolean is stored as its string form. An object or array returns 400 `ILLEGAL_ATTRIBUTE_VALUE`. | String | Clears to `null` |
| `RICH_TEXT` | A string. Plain text, Markdown-looking text, newlines and simple HTML (`<p>`, `<b>`, `<a href>`) are stored and returned verbatim. A value containing `<script>` and an `onerror` attribute returns 400 `INVALID_CONSTRAINT`. A number is stored as its string form. An object returns 400. | String, in both the short and expanded forms | Clears to `null` |
| `NUMBER` | A number or a numeric string. A non-numeric value returns 400 `ILLEGAL_ATTRIBUTE_VALUE`. `9007199254740993` is stored and returned exactly, `9223372036854775807` returns 400 `INVALID_PROPERTY_VALUE`, and `1e400` returns 200, after which a read of the item with its fields and later field writes returned 500; the sections after this table say what each surface does with such numbers. | Number | Clears to `null` |
| `DATE_TIME` | An ISO date-time with `Z` or an offset such as `+02:00`, with or without seconds and a fraction of up to nine digits. A date without a time, a date-time without a zone, the offset `+0200`, a space in place of the `T`, an epoch value and a fraction of ten digits return 400. Offsets from `-15:59` to `+15:59` were accepted. `-16:00`, `+16:00` and those seen between them and 18 hours returned 500 and changed nothing, and `+18:01` returns 400. | The date-time, in the offset it was written with | Clears to `null` |
| `STATUS` | An option key or title, in any letter case. An unknown option returns 400 `ILLEGAL_ATTRIBUTE_VALUE` with a message that names the value and no option. | The key string, or `{key, label, color}` when fields are expanded | 400 |
| `TAG` | Keys or titles, as an array or a single scalar, in any letter case. | An array of key strings, or `[{key, label, color}]` when expanded | `[]` |
| `LINK` | A URL string or `{url, displayText}`. `displayText` may be empty; an object without it, or with `null`, returns 400 `INVALID_CONSTRAINT`. | `{url, displayText}`; a bare URL is used as its own display text | 400 |
| `PERSON` | `{users: [{id} or {email}], teams: [{id}]}`, with `id` as a number or string. An unknown user returns 400. | `{assignedUsers, assignedTeams}` as integer arrays, or user and team objects when expanded | Both arrays empty |
| `TIMELINE` | `{start, end}`, each in the form `DATE_TIME` accepts. A missing end, and an end before the start, return 400 `INVALID_CONSTRAINT`; the two are compared as instants, and an end a microsecond before the start was accepted. | `{start, end}` | 400 |

The SDK builders send only what this table accepts: `dateField` and
`timelineField` take a `Date` or an ISO date-time with a zone, and `linkField`
shows the URL when no text is given. `describeFields` in the SDK, `fields-list`
in the CLI and `boards.describe` in the MCP server state the accepted input, an
example and the options of each field of a board. `[toolkit]`
(`sdk/test/fields.test.mjs`, `scripts/lib/cross-surface-field-parity.mjs`)

The field key in the `updateItemField` URL must be the key; a title returns 404
`ITEM_ATTRIBUTE_NOT_FOUND`. The `updateItemFields` body accepts a key or a
title. `updateItemFields` is atomic: one unknown field returns 400 and the
valid fields in the same body are not applied. `{}` returns 200 and changes
nothing. On `createItem`, an unknown field returns 400 `UNKNOWN_ATTRIBUTE`, and
`groupId` and `groupTitle` both place the item; an unknown `groupTitle` returns
400 `INVALID_ARGUMENT`.

`DEPENDENCY` values cannot be written. Every value shape tried on
`updateItemField`, `updateItemFields` and `createItem`, including `[]`, `{}`
and `null`, returned 400 `ILLEGAL_ATTRIBUTE_VALUE` with the message "Dependency
attribute values are not supported via the public API". `[unsupported]`
`[live 2026-11-29]` An unset dependency reads as `null` in both forms. The
field definition carries `{linkedAttributeKey, mode}`; the one observed named a
`TIMELINE` field with `mode: "STRICT"`. `[documented]` `[live 2026-11-29]`

### Numbers a double cannot hold

JSON text can spell a number outside the range of an IEEE double, such as `1e400`. These
bodies were sent to `updateItemField` on a `NUMBER` field as hand-written JSON
text: `[live 2026-11-29]`

| Body | Write | Afterwards |
| --- | --- | --- |
| `{"value":5}` | 200 | The value read back as 5. |
| `{"value":1e400}`, on the same item | 200 | `GET` of the item with `expand=fields` returned HTTP 500 `INTERNAL_SERVER_ERROR`. Four later field writes to that item also returned 500. `deleteItem` returned 200. |
| `{"value":-1e400}` | 400 `INVALID_PROPERTY_VALUE` (4007003) | Not read back. |
| `{"value":9223372036854775807}` | 400 `INVALID_PROPERTY_VALUE` (4007003) | Not read back. |

One accepted write therefore left an item on which the read with its fields
and each of the four field writes tried afterwards failed; the delete
succeeded. Whether such an item recovers was not observed. This is the strongest reason
for the toolkit policy: no surface sends a number outside the range of a double,
`NaN` or `Infinity`, and each refuses the body before any request. `[toolkit]`

| Surface | What refuses it | Result | Backing test |
| --- | --- | --- | --- |
| SDK | A JavaScript number cannot be `1e400`; the value is `Infinity`, and `JSON.stringify` would write `null`, which the API reads as a request to clear the value. The body encoder (`stringifyJsonBody` in `sdk/src/runtime/internal/request-builders.ts`), which serializes every JSON request body and every dry-run plan snapshot, refuses `NaN` and `Infinity`, and a `JSON.rawJSON("1e400")`, at any depth with a `TypeError`. | The call rejects before the request interceptor and `fetch`. `bulkUpdateItems` records that entry as failed and unattempted and keeps the completed entries before it. | `sdk/test/client.test.mjs` ("a JSON body with a non-finite number is refused before any request", "bulkUpdateItems reports a non-finite number as failed and unattempted and keeps the completed prefix"), `sdk/test/formal-preflight.test.mjs` |
| MCP, raw and curated | The client's JSON parser reads `1e400` as `Infinity`. `exactJson` tests integers only and passes it; the SDK encoder that every tool sends its body through, and that snapshots every plan, then refuses it. | A write tool returns a failed receipt with `attempted: false`. `plaky_plan_mutation` returns an error and no plan. | `mcp-server/test/http.test.mjs` ("a JSON number that overflows to Infinity is refused unattempted, never planned or sent as null"), `mcp-server/test/formal-results.test.mjs` ("a tool body that cannot be sent as written is refused before any request") |
| CLI | The strict JSON reader in `cli/internal/plakydx/helpers.go`, which every `--body` (inline, `@file`, `@-`) and every `items-bulk-update` entry passes through, refuses a number whose value is infinite as a double and names its JSON pointer, never the number. A finite number keeps the digits as written. | Exit status 1 and no request. One such entry refuses a whole bulk file, in a `--dry-run` too. | `cli/internal/cli/nonfinite_number_test.go` |

`scripts/test-cross-surface-parity.mjs` holds the raw CLI and raw MCP to the
same refusal for `1e400`, `1e999` and `-1e400` in a field value, inside an
array or object, in `updateItemFields` and in an ID position.

The SDK encoder also refuses binary data as a JSON body: a typed array, a
`DataView`, a `Buffer`, an `ArrayBuffer` or a `SharedArrayBuffer` at any depth,
and a view or `Buffer` at the root, with a `TypeError` before any request.
`JSON.stringify` would have written each as an object of indexes or as `{}`.
An `ArrayBuffer` passed as the whole body of `client.request` is still sent as
bytes. `[toolkit]` (`sdk/test/client.test.mjs`: "binary data is refused as a
JSON body, at the root and nested, before any request")

`9223372036854775807` is a different case: it is finite, and JSON text carries
it, but a double does not hold it exactly. The API answered 400 to those
digits. `[live 2026-11-29]` An integer beyond the safe range (above 2^53 - 1 in
magnitude) in a request body is handled differently by each surface, because
only one of them still holds the digits the caller wrote. `[toolkit]`

| Surface | `{"value":9007199254740993}` in a body | Backing test |
| --- | --- | --- |
| Raw CLI | Sends the digits exactly. `--body` is decoded without converting numbers. | `cli/internal/cli/raw_table_test.go` |
| MCP, raw and curated | Refuses before any request. The JSON parser has already rounded the number, so the tool cannot send what was written. | `mcp-server/test/exact-body.test.mjs` |
| SDK | Sends what the JavaScript number holds, `9007199254740992` here. The rounding happened in the caller's program, before the SDK was called. A value made with `JSON.rawJSON("9007199254740993")`, or returned by a `toJSON` method, is sent with its digits. | `sdk/test/client.test.mjs`, `sdk/test/formal-preflight.test.mjs` |

The MCP rule covers every number in a raw tool `body` and in the `input` of
`plaky_plan_mutation` and `plaky_execute_mutation_workflow`, at any depth: a
number that is integer-valued and outside the safe-integer range is a
validation error that says it cannot be carried exactly through JSON in this
server. The result is a failed receipt with `attempted: false`, no request is
made and no plan is returned. Every double at or beyond 2^53 is
integer-valued, so `1e21` and `1e308` are refused as well, although JSON would
have carried those two unchanged. A safe integer and a decimal string are sent
as given, and identifier positions already take a canonical decimal string.
`[toolkit]` (`mcp-server/test/exact-body.test.mjs`) A fraction, or a number with
an exponent, is sent as the double the parser read. Digits a double drops
(`0.12345678901234567890123`, `1e-400`) are gone before the tool sees the value
and cannot be refused, where the CLI sends them as written. `[toolkit]`
(`scripts/test-cross-surface-parity.mjs`, class "digits a double drops") A `NUMBER`
field accepts a numeric string. `[live 2026-11-29]` Whether a numeric string
above 2^53 is stored exactly is `[unverified]`.

An MCP tool also refuses a body that has an own property named `__proto__`,
at any depth, with a validation error naming the key and the same failed,
unattempted result. Copying a parsed object drops that key, so the tool would
otherwise send a body other than the one it was given and report the write
completed. `constructor`, `toString` and other ordinary names are sent as
given. `[toolkit]` (`mcp-server/test/exact-body.test.mjs`,
`scripts/test-codegen-mcp-v2.mjs`)

### Text that is not well-formed Unicode

These bodies were sent to `updateItemField` on a `STRING` field as hand-written
JSON text, one fresh item for each. Every write returned 200.
`[live 2026-11-29]`

| Value sent | Stored value, as code points |
| --- | --- |
| `"abc"` | U+0061 U+0062 U+0063 |
| `a`, U+1F600 written as the escape pair `\ud83d\ude00`, `b` | U+0061 U+1F600 U+0062 |
| The same three characters with U+1F600 as literal UTF-8 | U+0061 U+1F600 U+0062 |
| `a`, a literal U+FFFD, `b` | U+0061 U+FFFD U+0062 |
| `"a\ud800b"`, an unpaired high surrogate escape | U+0061 U+003F U+0062: the surrogate is stored as `?` |

A later plain write to the item that received the unpaired surrogate returned
200 and read back correctly. `[live 2026-11-29]`

The API therefore answers 200 and stores something other than what was sent.
The toolkit policy is stricter: no surface sends text that is not well-formed
Unicode, and none repairs it by writing U+FFFD or `?` in its place. Each
refuses the call before any request is made. `[toolkit]` One repair happens
outside the toolkit: the platform's `File` constructor has already replaced an
unpaired surrogate in a file name with U+FFFD before the SDK sees the object.
(`sdk/test/client.test.mjs`)

| Surface | What refuses it | Backing test |
| --- | --- | --- |
| SDK | The body encoder refuses an unpaired surrogate in a string or property name of a JSON body or plan, at any depth, with a `TypeError`. The transport refuses one in the path, a query name or value and a text body, and upload validation refuses one in a file name. | `sdk/test/client.test.mjs` ("a JSON body string or property name with an unpaired surrogate is refused before any request", "an unpaired surrogate in a path, query, raw string body or upload file name is refused before any request"), `sdk/test/formal-preflight.test.mjs` |
| MCP, raw and curated | The tool receives the unpaired surrogate from its client's JSON parser, and the SDK encoder and upload validation refuse it. A raw write tool, and a mutation workflow as a preview or as an execution, returns a failed receipt with `attempted: false`. | `mcp-server/test/formal-results.test.mjs` ("a tool body that cannot be sent as written is refused before any request"), `scripts/test-cross-surface-parity.mjs` |
| CLI | The strict JSON reader refuses a string or property name with an escape in U+D800 to U+DFFF outside a high-then-low pair, or with bytes that are not UTF-8, and names its JSON pointer, never the value. The Go client refuses a flag value with bytes that are not UTF-8 where it would become a body property, a query value, a path segment or an upload file name. Exit status 1. | `cli/internal/cli/malformed_text_test.go`, `cli/internal/plakydx/malformed_text_test.go`, `cli/internal/plakysdk/text_test.go` |

Well-formed text is sent as written on every surface: an astral character, a
literal U+FFFD and control characters reach the wire unchanged. `[toolkit]`
(`sdk/test/client.test.mjs`: "well-formed strings, astral characters, U+FFFD
and control characters reach the wire byte for byte";
`cli/internal/cli/malformed_text_test.go`;
`scripts/test-cross-surface-parity.mjs`, which also holds the raw CLI and raw
MCP to the same refusal for an unpaired high or low surrogate in a field value,
a field key, a title, a comment text, a file name and a reaction value)

## CSV export

`[toolkit]` for this whole section (`sdk/test/workflows.test.mjs`,
`cli/internal/cli/csv_exact_test.go`, `cli/internal/cli/root_test.go`,
`mcp-server/test/protocol.test.mjs`, `scripts/lib/cross-surface-csv-parity.mjs`).

Three writers produce CSV: SDK `exportItems(..., {format:"csv"})`, the SDK
chunk readers `readItemExportChunk` and `iterateItemExportChunks`, which the
MCP `export.items` workflow uses, and CLI `items-export --format csv`. In all
three, top-level columns come first in sorted order and one column per field
follows, sorted by label. Field columns use field keys as identity and
disambiguate duplicate labels, missing keys, and labels that collide with
top-level columns. Arrays and objects use canonical JSON with sorted object
keys and preserved array order, and whatever is written ends with one
newline.

SDK `exportItems` and CLI `items-export` write the same bytes for the fixture
in `scripts/lib/cross-surface-csv-parity.mjs`, which `npm run parity:test` runs. One
loopback server gives both the same response bytes, and the two outputs are
compared byte for byte in the `spreadsheet` and in the `raw` safety mode. The
fixture is shaped like the contract: two pages, every item states all 18
documented `ItemResponse` keys, some item carries every board field, and the
values include duplicate labels, a label equal to a top-level key, integers
above 2^53, number spellings such as `1.0` and `1e2`, nested arrays and
objects, and cells that need spreadsheet protection.

No writer has a `fields` column: the per-field columns carry that array. An
entry of it that is not an object, or that has neither a `name`, a `title` nor
a `key` as non-empty text, has no column, and neither does a second entry of an
item with the same key. The contract documents no such entry; use JSON or JSONL
where they matter.

Outside that fixture the writers differ. Each difference below was produced
by running them against one loopback fixture; no tracked test asserts any of
them. The two SDK writers share their sorting and quoting code
(`sdk/src/workflows/internal/csv.ts`).

| Input | SDK `exportItems` | SDK chunk readers and MCP `export.items` | CLI `items-export` |
| --- | --- | --- | --- |
| A board with no items | Prints nothing. | Prints nothing. | Prints the header row. |
| A board field that no item carries | No column. | A column. | A column. |
| Top-level columns | The keys that some item states, without `fields`. | The 17 documented keys other than `fields`, empty where an item states none. (`sdk/test/workflows.test.mjs`: "streaming CSV keeps the ItemResponse columns and the seed schema when resumed on a later page") | As the chunk readers. |
| A label with an astral character beside a label that starts in U+E000 to U+FFFF | The astral label sorts first: JavaScript compares UTF-16 code units. | As `exportItems`. | The astral label sorts last: Go compares bytes. |
| A cell that starts with U+FEFF | Quoted. | Quoted. | Not quoted. |
| A cell that starts with U+0085 | Not quoted. | Not quoted. | Quoted. |
| A cell that is exactly `\.` | Not quoted. | Not quoted. | Quoted. |
| U+2028 inside a string of an array or object cell | Written as the character. | Written as the character. | Written as the six characters `\u2028`. |

CSV headers and string cells default to spreadsheet-safe mode. A leading apostrophe is
added when the first non-space/tab character is `=`, `+`, `-`, or `@`, or when
the original string begins with tab, carriage return, or line feed. Numbers,
booleans, and null are not rewritten. Callers that need unmodified string cells
can set SDK `csvSafety:"raw"` or CLI `--csv-safety raw`; raw CSV must not be
opened in a spreadsheet unless its source is trusted.

Bounded SDK export iterators count serialized UTF-8 bytes before adding each
item and return a page/index cursor when an item or byte cap is reached. CSV
streaming freezes the header from board field definitions and one bounded seed
page, yields valid earlier pages before raising `PlakyCsvSchemaChangeError` if a
later page introduces a populated unknown column, and pairs `cursor` with
`csvSchema` across resumed SDK and MCP `export.items` chunks. The legacy materializing SDK workflows cap results at 10,000 records and
16 MiB and throw a limit error rather than reporting a partial result as
complete. CLI `items-export` applies the same 16 MiB default output cap and
streams pages directly to stdout; it supports `--max-items`, `--max-bytes`,
`--page`, and `--page-index` for bounded continuation.

## Comments listing

`listItemComments` is non-paginated and returns a bare JSON array of comments,
not a `{ data, hasMore }` envelope. `[documented]` `comments.list` normalizes
that array into a single `PagedResult` page so `iterate`/`listAll` behave like
the other list resources. `[toolkit]` (`sdk/test/comments.test.mjs`)

A reply created with `repliesToId` is nested under the root comment's
`replies`, and the list returns root comments only. An unknown `repliesToId`
returns 404. `[live 2026-11-29]`

## Reactions contract

`replaceCommentReactions` is `PUT
/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}/reactions`.
`[documented]`

Request body (each `value` is the emoji Unicode codepoint hex, not the emoji
character or a shortname): `[documented]`

```json
{ "reactions": [{ "value": "1f44d" }] }
```

The server accepted an arbitrary string as `value` and returned 400 when
`reactions` was missing. `[live 2026-11-29]`

Response is HTTP 200 with a keyed map (not an array, not 204). Keys are reaction
codes; inner objects carry `createdById` (number) and `createdAt`:
`[documented]` `[live 2026-11-29]`

```json
{ "reactions": { "1f44d": [{ "createdById": 1001, "createdAt": "2026-06-28T12:00:00Z" }] } }
```

An empty `reactions` array removes the caller's reactions. `[documented]` It
returned `{}`. `[live 2026-11-29]`

## Real request/response payloads

These are the captured shapes for each mutation. Field values are illustrative;
key sets and types are from live responses. `[live June 2026]` unless a line
says otherwise. Every status below is also `[documented]` and
`[live 2026-11-29]`.

### createItem (HTTP 201)

Request (`fields` is an object map keyed by field key or title, not an array):

```json
{ "title": "smoke: item", "fields": { "string-2": "hi" } }
```

Response keys: `archived`, `board`, `commentCount`, `createdAt`, `createdBy`,
`deleted`, `deletedAt`, `fields`, `fileCount`, `group`, `id`, `parent`,
`ranking`, `space`, `subitems`, `subscribedTeams`, `subscribedUsers`, `title`.
`createdBy`, `board`, `space`, and `group` are numbers when unexpanded; `fields`
is an array of `{ key, type, title, value }`.

### updateItemField (HTTP 200)

`PATCH .../items/{itemId}/fields/{fieldKey}` (for example `fieldKey` = `string-2`):

```json
{ "value": "new value" }
```

Returns the full item (same keys as createItem). `[live June 2026]`
`[live 2026-11-29]`

### updateItemFields (HTTP 200)

`PATCH .../items/{itemId}/fields` with a map of field key (or title) to value:

```json
{ "string-2": "new value" }
```

Returns the full item.

### createItemComment (HTTP 200)

Request uses `text`; the response uses `content`: `[live June 2026]`
`[live 2026-11-29]`

```json
{ "text": "smoke: comment" }
```

Response keys: `content`, `createdAt`, `createdBy`, `deleted`, `id`, `pinned`,
`reactions`, `replies`, `updatedAt`. On create, `reactions` and `replies` are
empty arrays and `updatedAt` is `null`. `createdBy` is a number.

### updateItemComment (HTTP 200)

`PUT .../comments/{commentId}` with `text`; the response uses `content`.
The update sets `updatedAt`, also when the text is the text already stored.
`[live 2026-11-29]` See [Repeating a write](#repeating-a-write).

### deleteItem / deleteItemComment (HTTP 200)

`DELETE` with an empty response body (no JSON). `[live June 2026]`
`[live 2026-11-29]` Afterwards a `GET`, `DELETE` or `PATCH` of the item returns
404 `ITEM_NOT_FOUND`, and a second comment delete returns 404.
`[live 2026-11-29]`

### Item files

`uploadItemFile` returns 201 with `id`, `name`, `extension`, `fileType`, `size`,
`description`, `createdAt` and `uploadedBy`. A zero-byte file returns 400.
`listItemFiles` returns a bare array. `getItemFileDownload` returns an HTTPS
`url` and an integer `expiresInSeconds`. `updateItemFile` returns 200, and an
empty name returns 400. `deleteItemFile` returns 200 with an empty body, after
which `GET` and `DELETE` return 404. `[live 2026-11-29]`

The stored `name` of an upload is the file name without its extension. These
`Content-Disposition` headers of the file part were sent in hand-built
multipart bodies, and each upload returned 201: `[live 2026-11-29]`

| File part header | Stored `name` |
| --- | --- |
| `form-data; name="file"; filename="plain.txt"` | `plain` |
| `filename="résumé.txt"`, quoted, as raw UTF-8 | `résumé` |
| `form-data; filename*=utf-8''r%C3%A9sum%C3%A9.txt; name=file`, the RFC 5987 form with no plain `filename` | `résumé` |
| `filename="a`, U+1F600, `b.txt"`, quoted, as raw UTF-8 | `a`, U+1F600, `b` |
| `filename="we%22ird.txt"` | `we_ird` |
| `filename="we\"ird.txt"` | `we_ird` |

Both spellings of a non-ASCII name gave the same stored name, and both
spellings of a double quote were stored as `_`. `[live 2026-11-29]`

Every surface writes the quoted form: `form-data; name="file";
filename="<name>"`, with the name as raw UTF-8 and a double quote written as
`%22`. The SDK and MCP send the part the platform's `FormData` serializes, and
the Go client writes the same header by hand, where Go's own multipart writer
would escape a quote with a backslash. `[toolkit]`
(`scripts/test-cross-surface-parity.mjs` compares the header raw MCP and the
raw CLI send for an ASCII, an accented, a CJK and an astral name and for names
with a quote, a semicolon and a percent sign, and the header the SDK sends for
an ASCII name; `cli/internal/plakysdk/multipart_name_test.go`) A name with a
double quote uploaded through the toolkit is therefore expected to be stored
with `_` in its place. `[inferred]`

## Webhooks (none exposed)

Plaky's public API exposes no webhooks endpoint: the generated OpenAPI types
declare no webhooks. `[not exposed]` `GET /v1/public/webhooks` returns `404` on
both the generic and tenant hosts. `[live June 2026]` On the generic host it
returned 404 again, with a problem-details body; the tenant host was not
probed that day. `[live 2026-11-29]` The SDK ships no webhook-verification
helper. `[toolkit]` See `SECURITY.md`.

## Open evidence gaps

Only a live result can settle these. Until one exists, treat the related
statements above as their tags say.

- **Four nullable response properties.** Whether Plaky ever returns `null` for
  `BoardResponse.defaultBoard`, `BoardResponse.description`,
  `ItemResponse.deleted` or `ItemResponse.subscribedUsers`. The other eight
  listed under
  [Live-verified nullable wire fields](#live-verified-nullable-wire-fields)
  were observed `null` on 2026-11-29.
- **Restricted fields.** Everything under
  [Field permissions](#field-permissions), which needs a second user.
- **`DEPENDENCY` value shape.** The value of a dependency set in the Plaky UI
  has not been observed; only the unset `null` has.
- **IDs above 2^53 as real entity IDs.** A `NUMBER` field value of
  `9007199254740993` round-trips exactly, but no real entity ID that large has
  been seen.
- **The largest `NUMBER` value.** `9007199254740993` is stored and
  `9223372036854775807` returns 400; the boundary between them was not
  searched. A number as a JavaScript program would write the double nearest
  the largest `int64` was not sent.
- **An item after `1e400`.** Whether the HTTP 500 ever clears without deleting
  the item, and whether `getItem` without `expand=fields` or `listItems` on
  the board also fail. Only a read with `expand=fields`, later field writes and
  the delete were observed. `1e400` was sent through `updateItemField` only,
  not through `updateItemFields` or `createItem`, and to a `NUMBER` field only.
- **Unpaired surrogates elsewhere.** Only a high surrogate in a `STRING` field
  value was sent. A low surrogate alone, and any other position (a `RICH_TEXT`
  value, a title, a comment text, a field key), were not.
- **Upload file names.** Only a double quote was seen to be replaced. Whether
  other characters are replaced, what is stored for a name with no extension
  or with several dots, and which name wins when a part states both `filename`
  and `filename*`, were not observed.
- **An empty filter entry.** What `listUsers` returns for `emails=`, which the
  raw MCP tool sends for `emails: [""]`; see
  [Server-side filters](#server-side-filters).
- **Rate limiting.** The 429 body and any `Retry-After` header.
- **Tenant host.** Whether the generic host ever fails to route for an account,
  and the webhooks 404 on the tenant host, last observed in June 2026.
- **`UserDetails.customFields` item shape**, marked
  `x-plaky115-evidence: unverified` in the overlay. The array was empty on
  2026-11-29, so no item has been observed.
- **Ambiguous outcomes.** What the server did when a write timed out or its
  acknowledgement was lost.
- **Repeated writes.** A repeated field update on a type other than `STRING`,
  and an identical repeat of `createItem`, `createItemGroup` or
  `uploadItemFile`. See [Repeating a write](#repeating-a-write).
- **`null` in a response array.** Whether Plaky returns `null` for any of the
  fifteen optional arrays listed at the end of
  [Live-verified nullable wire fields](#live-verified-nullable-wire-fields).
- **A numeric string above 2^53.** Whether a `NUMBER` field stores such a
  string exactly; see [Field values](#field-values).
