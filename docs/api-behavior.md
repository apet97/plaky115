# Plaky API behavior

The accepted public contract covers 35 operations (18 GETs and 17 writes).
The pagination, expansion and payload observations below come from the June 2026
workspace sweep. The following item and field rules come from the accepted
[OpenAPI contract](../api-1.yaml).

## Item groups and subscribers

| Operation | Route relative to an item | Behavior |
| --- | --- | --- |
| `moveItemToGroup` | `PATCH /group` | Send `{"itemGroupId":321}` to append the item to a group on its board. Returns the updated item. |
| `getSubscriptions` | `GET /subscriptions` | Returns active subscribers grouped into `users` and `teams`. |
| `overrideSubscriptions` | `PUT /subscriptions` | Replaces all subscribers. Send the full desired `userIds` and `teamIds` arrays. Two empty arrays clear them. Success has an empty body. |

On create, `ItemCreateRequest` accepts `subscribedUserIds` and
`subscribedTeamIds`. Omitting `subscribedUserIds` uses the creator and
template defaults. An explicit empty array is transmitted as supplied.

## Field permissions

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

- The SDK and CLI default to `https://api.plaky.com`.
- Real workspaces are account-prefixed, for example `https://<account>.api.plaky.com`.
- Set the host explicitly when the generic host does not route for your account:
  - SDK: `new PlakyClient({ apiKey, serverURL: "https://<account>.api.plaky.com" })`
  - CLI: `plaky115 --server-url https://<account>.api.plaky.com ...`
  - Live sweep: `PLAKY115_BASE_URL=https://<account>.api.plaky.com`
- The toolkit does not hardcode a tenant host as the default; deriving the host
  from the account is the caller's responsibility.

## Retries and idempotency keys

The SDK and Go CLI retry transient `GET` failures only. `POST`, `PUT`, `PATCH`, and
`DELETE` requests are attempted once, even when `maxRetries` and an explicit
idempotency key are present. Plaky's public contract does not document write
deduplication, so the SDK does not infer that a key makes a mutation safe to
repeat.

Resource methods do not generate or attach idempotency keys automatically. A
caller-supplied `params.idempotencyKey` takes precedence over the per-request
`options.idempotencyKey`; when neither is supplied, the header is omitted.
`newIdempotencyKey()` remains available for applications that want to create and
manage a stable request identifier explicitly.

## Transport boundaries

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

## Live-verified nullable wire fields

Live `GET` validation against a real workspace confirmed that Plaky returns
`null` for eight optional string fields that upstream `api-1.yaml` declares as
non-nullable strings:

- `UserDetails`: `birthDay`, `location`, `mobilePhone`, `phone`, `title`, `workAnniversary`
- `ItemAttributeDefinition`: `description`
- `NumberConfiguration`: `customUnitValue`

`overlays/plaky115-dx.overlay.yaml` widens these eight properties to
`[string, "null"]` so schema validation (`npm run live:read`) and generated
TypeScript types match actual API payloads.

## Pagination

The API is strictly page-based. Confirmed live:

- `page` and `pageSize` are honored. `pageSize=2` returns 2 items with
  `hasMore: true`, and page 1 differs from page 2.
- `limit` is not a server parameter. `limit=2` returned the full result set
  (all 28 items), so the server ignored it.
- `offset` is not a server parameter. `offset=2` returned the same first id as
  `offset=0`, so the server ignored it.

The SDK iterators expose a `limit` option, but it is a client-side cap on the
total number of items yielded. It is not sent to the server. There is no
server-side `offset`. List pages return `{ data, hasMore }`.

```ts
// Walk pages; stop after 500 items client-side.
const items = await client.items.iterate({ spaceId, boardId, pageSize: 100, limit: 500 }).toArray();
```

### Page-count safety valve

Both the SDK and the CLI cap an unbounded paging loop at the same number of
pages (`10000`) so a server that always reports `hasMore: true` cannot spin
forever. This is a safety valve, not an API contract, and it is not
configurable:

- SDK: `MAX_PAGES` in `sdk/src/runtime/pagination.ts` throws a `RangeError` when
  exceeded.
- CLI: `maxPaginationPages` in `cli/internal/cli/curated_helpers.go` aborts with an error
  when exceeded.

### Bounded item search

`searchItemsDetailed(client, { space, board, query, limit })` defaults to a
200-item scan cap and returns `data`, `scanned`, `matched`, `complete`,
`truncated`, and an exact page/index `continuation` when more records remain.
`complete` and `truncated` are mutually exclusive. The deprecated
`searchItems()` wrapper preserves its array return for compatibility. CLI
`find --type item` uses the same default scan bound.

## Expand serialization

`expand` is declared `explode: false` in the spec. Confirmed live, the API
accepts both forms and fully expands every listed relationship:

- comma form (spec-aligned): `?expand=group,createdBy`
- repeated form: `?expand=group&expand=createdBy`

The SDK serializes `expand` as the comma form. When unexpanded, relationship
fields (for example `createdBy`, `board`, `space`, `group`) are numeric ids;
when expanded, `createdBy` becomes `{ id, email, name, type }`.

Item operations accept exactly seven expand values: `space`, `board`, `group`,
`createdBy`, `parent`, `subscriptions`, `fields` (`subscriptions` covers
subscribed users and teams). Any other value, including `subitems`,
`subscribedUsers`, or `subscribedTeams`, returns HTTP 400
`UNKNOWN_EXPAND_FIELD`. `ItemExpand` mirrors this enum; subitem objects are
reachable via `items.listSubitems`.

## Server-side filters

`listUsers` accepts `emails` (array, repeated keys: `?emails=a&emails=b`),
`status`, and `type`; `listItems` accepts `boardViewId`, `parentId`, and
`subitemsBehaviour`. These are threaded through the SDK, the CLI raw commands,
and the MCP raw tools (`emails` is a repeatable `--emails` flag / `z.array`
input). Confirmed live: `?emails=<address>` narrows the user list to the match.

## CSV export

SDK `exportItems(..., {format:"csv"})` and CLI `items-export --format csv`
produce the same deterministic CSV. Top-level columns sort first. Field columns
use field keys as identity and disambiguate duplicate labels, missing keys, and
labels that collide with top-level columns. Arrays and objects use canonical
JSON with sorted object keys and preserved array order, and the file ends with
one newline.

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
not a `{ data, hasMore }` envelope. `comments.list` normalizes that array into a
single `PagedResult` page so `iterate`/`listAll` behave like the other list
resources.

## Reactions contract

`replaceCommentReactions` is `PUT
/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}/reactions`.

Request body (each `value` is the emoji Unicode codepoint hex, not the emoji
character or a shortname):

```json
{ "reactions": [{ "value": "1f44d" }] }
```

Response is HTTP 200 with a keyed map (not an array, not 204). Keys are reaction
codes; inner objects carry `createdById` (number) and `createdAt`:

```json
{ "reactions": { "1f44d": [{ "createdById": 1001, "createdAt": "2026-06-28T12:00:00Z" }] } }
```

An empty `reactions` array removes the caller's reactions.

## Real request/response payloads

These are the captured shapes for each mutation. Field values are illustrative;
key sets and types are from live responses.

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

Returns the full item (same keys as createItem).

### updateItemFields (HTTP 200)

`PATCH .../items/{itemId}/fields` with a map of field key (or title) to value:

```json
{ "string-2": "new value" }
```

Returns the full item.

### createItemComment (HTTP 200)

Request uses `text`; the response uses `content`:

```json
{ "text": "smoke: comment" }
```

Response keys: `content`, `createdAt`, `createdBy`, `deleted`, `id`, `pinned`,
`reactions`, `replies`, `updatedAt`. On create, `reactions` and `replies` are
empty arrays and `updatedAt` is `null`. `createdBy` is a number.

### updateItemComment (HTTP 200)

`PUT .../comments/{commentId}` with `text`; the response uses `content`.

### deleteItem / deleteItemComment (HTTP 200)

`DELETE` with an empty response body (no JSON).

## Webhooks (none exposed)

Plaky's public API exposes no webhooks endpoint: `GET /v1/public/webhooks`
returns `404` on both the generic and tenant hosts, and the generated OpenAPI
types declare no webhooks. The SDK ships no webhook-verification helper. See
`SECURITY.md`.
