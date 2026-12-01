# plaky115

[![npm](https://img.shields.io/npm/v/plaky115)](https://www.npmjs.com/package/plaky115)
[![Node.js >=22.12](https://img.shields.io/badge/node-%3E%3D22.12-339933?logo=node.js&logoColor=white)](package.json)
[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Unofficial TypeScript SDK for the Plaky public API. The public entry point is
the hand-written `PlakyClient`. Not affiliated with, endorsed by, or sponsored
by Plaky or CAKE.com.

Repository documentation: [overview](https://github.com/apet97/plaky115#readme) ·
[verified API behavior](https://github.com/apet97/plaky115/blob/main/docs/api-behavior.md) ·
[security](https://github.com/apet97/plaky115/blob/main/SECURITY.md)

## Installation

```bash
npm install plaky115
```

Requires Node.js `>=22.12` or another runtime with native `fetch`,
`AbortController`, Web Streams, and async iterables.

## Quick Start

```ts
import { PlakyClient } from "plaky115";

const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
});

const spaces = await client.spaces.list();
console.log(spaces.data);
```

## Base URL

Real Plaky workspaces are account-prefixed (for example
`https://<account>.api.plaky.com`). The client defaults to
`https://api.plaky.com`; set the host explicitly when the generic host does not
route for your workspace:

```ts
const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
  serverURL: "https://<account>.api.plaky.com",
});
```

The API is page-based: `page` and `pageSize` are server parameters, while the
iterator `limit` is a client-side cap. Verified wire behavior is documented at
<https://github.com/apet97/plaky115/blob/main/docs/api-behavior.md>.

Remote hosts must use HTTPS; plain HTTP is accepted only for literal loopback
hosts used in local tests. Credential-bearing requests never follow redirects,
and a request interceptor cannot change the configured origin or HTTP method
(rewriting a read into a write throws `PlakyReadOnlyError` on read-only paths,
and any other method change throws `PlakyError` before dispatch).

## Authentication

Pass an API key string or an async provider. The provider is resolved for each
request.

```ts
const client = new PlakyClient({
  apiKey: async () => process.env.PLAKY115_API_KEY ?? "",
});
```

No object the client hands out has a property whose value is the key. A string
key is kept inside a provider function, so `client.options.apiKey` and
`client.requestOptions().apiKey` are functions that return it. Logging,
inspecting, serializing or cloning the client, a resource or either options
object shows a function, and a copy of either options object still works.

## Resource API

Resources are grouped under `PlakyClient`.

```ts
const space = await client.spaces.get(123);
const expandedSpace = await client.spaces.get({ spaceId: 123, expand: ["board"] });
const boards = await client.boards.list({ spaceId: 123 });
const item = await client.items.get({ spaceId: 123, boardId: 456, itemId: 789 });
const users = await client.users.list({ emails: ["teammate@example.com"], status: "ACTIVE", type: "MEMBER" });
```

Every method that returns a promise reports a refusal made before the request,
such as an invalid ID, as a rejection and never throws synchronously. `iterate`
returns its iterator at once: it checks its own `pageSize` and `limit` when
called, and an invalid ID rejects from the first read (`next`, `firstPage`,
`toArray`, `pages` or `for await`).

Item creation accepts optional `subscribedUserIds` and `subscribedTeamIds`.
For IDs above the JavaScript safe-integer limit, pass decimal strings. The SDK
sends these body fields as exact JSON integer tokens.

```ts
const target = { spaceId: 123, boardId: 456, itemId: 789 };
const subscribers = await client.items.getSubscriptions(target);
const move = await client.items.moveToGroup({ ...target, body: { itemGroupId: 321 }, dryRun: true });
const replacement = await client.items.overrideSubscriptions({
  ...target, body: { userIds: ["9007199254740993"], teamIds: [] }, dryRun: true,
});
const updated = await client.items.updateField({ ...target, itemFieldKey: "status-1", body: { value: "Done" } });
```

Executing the move appends the item to the destination group on the same board.
Executing the replacement sets the complete subscriber list and returns void.

`describeFields` says what each field of a board accepts, with its options and
an example, and the builders produce values the API accepts. A `TypeError`
before any request names a value it would refuse, such as a date without a
time.

```ts
import { dateField, describeFields, linkField, timelineField } from "plaky115";

const board = await client.boards.get({ spaceId: 123, boardId: 456 });
for (const { key, type, writable, input, example, options } of describeFields(board)) {
  console.log(key, type, writable, input, example, options?.map(({ title }) => title));
}
await client.items.updateFields({
  spaceId: 123, boardId: 456, itemId: 789,
  body: {
    "status-1": "Done",
    "date_time-1": dateField(new Date()),
    "timeline-1": timelineField({ start: "2026-12-01T09:00:00Z", end: "2026-12-05T17:00:00Z" }),
    "link-1": linkField({ url: "https://example.com", displayText: "Brief" }),
  },
});
```

Two write bodies must be complete, because the live API (observed 2026-11-29)
treats a missing property as a request to clear:

- `items.overrideSubscriptions` requires both `userIds` and `teamIds`. An
  omitted array is read as empty and removes those subscribers. Pass an empty
  array to remove every subscribed user or team deliberately.
- `items.updateField` requires `body.value`. A body without it is read as
  `{ value: null }` and clears the field. Pass `{ value: null }` to clear
  deliberately.

A body missing one of these, or carrying it as `undefined`, is rejected with a
`TypeError` before any request, and the subscription dry-run plan fails the
same way. In `items.updateFields` an `undefined` entry is not sent, so that
field keeps its value; send `null` to clear it.

`JSON.stringify` writes `null` for values JSON cannot carry, which would clear
a value: `NaN` or `Infinity`, an invalid `Date`, and `undefined`, a function or
a symbol as an array element (a hole in a sparse array included). Any JSON
request body or dry-run plan that contains one, at any depth, is rejected with
a `TypeError` before any request. `bulkUpdateItems` reports that update as
`failed` with `attempted: false`. Pass `null` where a clear is intended. An
object property set to `undefined`, a function or a symbol is still omitted
from the request, as before. A body nested too deeply to check, a few thousand
levels depending on the runtime's stack, is rejected with a `RangeError`, also
before any request.

Binary data has no JSON form. A typed array, a `DataView` or a `Buffer` passed
as a body, and any of those or an `ArrayBuffer`, a `Blob` or a `File` inside a
JSON body at any depth, is rejected with a `TypeError` before any request. Send
a file with `client.itemFiles.upload`. An `ArrayBuffer` or a `Blob` passed as
the whole body of `client.request` is a raw body, as a string is: its bytes are
sent as they are and no JSON content type is added.

An object whose own state JSON cannot see is refused the same way: a `Map`, a
`Set`, a `RegExp`, an `Error`, a `Promise`, a stream or an instance that keeps
its state in private fields, all of which JSON would send as `{}`. Plain
objects, arrays, objects with `toJSON` and instances with enumerable
properties are sent as JSON writes them. As in JSON, an object property that
holds `undefined`, a function or a symbol is left out.

A write body is serialized once. Every check reads that frozen JSON copy and
the copy is what is sent, so a getter or a `toJSON` method cannot show a check
one value and the API another. A number made with `JSON.rawJSON` is sent with
the digits it was written with, also where a double would not hold them.

A string with an unpaired surrogate (`"a\ud800b"`) is not well-formed Unicode,
and encoders disagree about it: `JSON.stringify` writes an escape, while URLs,
form data and other toolkits substitute U+FFFD. The SDK refuses one before any
request, with a `TypeError`, in a JSON body or dry-run plan (string values and
property names), a request path or path segment, a query name or value, and a
raw string body. An upload file name is refused with `UploadValidationError`.
Use `text.toWellFormed()` first if replacing the surrogate is what you want.
`itemFiles.upload` sends the file with the media type in `contentType`, or with
the type of the `Blob` when none is given. A `Blob` lower-cases its whole media
type, so it is sent in lower case, the value of a parameter included. A
`contentType` with a character outside printable ASCII is refused with
`UploadValidationError` (`invalid-media-type`), because the multipart part would
otherwise be sent as `application/octet-stream`. A `Blob` built with such a type
has none, so a file uploaded without `contentType` is then sent as
`application/octet-stream`. Spaces around the `;` of
a parameter are optional, and one spelling is sent: `text/plain ; charset=utf-8`
goes out as `text/plain;charset=utf-8`.

Item Groups are paged and expose typed helpers for all six public operations:

- `client.itemGroups.list`, `client.itemGroups.iterate`, and
  `client.itemGroups.listAll`
- `client.itemGroups.get`, `client.itemGroups.create`, and
  `client.itemGroups.update`
- `client.itemGroups.archive` and `client.itemGroups.delete` (bodyless void
  operations)

```ts
const createdGroup = await client.itemGroups.create({
  spaceId: 123,
  boardId: 456,
  body: { title: "In review", color: "#7B61FF" },
});

if (createdGroup.id !== undefined) {
  await client.itemGroups.archive({ spaceId: 123, boardId: 456, itemGroupId: createdGroup.id });
}
```

Item files use `Blob`/`FormData`; the SDK does not accept filesystem paths:

- `client.itemFiles.list` returns the API's bare array.
- `client.itemFiles.upload`, `client.itemFiles.get`, `client.itemFiles.update`,
  and `client.itemFiles.delete` cover attachment metadata and lifecycle
  operations.
- `client.itemFiles.getDownload` returns short-lived metadata once; it never
  follows the signed URL, and transport/decode failures suppress error causes
  and response bodies so a reflected capability URL is never exposed.

```ts
const uploadedFile = await client.itemFiles.upload({
  spaceId: 123,
  boardId: 456,
  itemId: 789,
  file: new Blob(["report contents"], { type: "text/plain" }),
  fileName: "report.txt",
});

if (uploadedFile.id !== undefined) {
  const download = await client.itemFiles.getDownload({
    spaceId: 123,
    boardId: 456,
    itemId: 789,
    itemFileId: uploadedFile.id,
  });
  // `download.url` is returned once. The SDK does not follow or log it.
}
```

Generated OpenAPI schema types are exported as type-only escape hatches:

```ts
import type { PlakyOpenApiComponents } from "plaky115";

type SpaceResponse = PlakyOpenApiComponents["schemas"]["SpaceResponse"];
```

`PlakyOpenApiComponents` mirrors the accepted contract exactly, including its
closed response enums: `UserResponse["status"]` is `"ACTIVE" | "INACTIVE" |
"PENDING"` and nothing else. The SDK does not validate responses, so Plaky can
return a value the contract does not list yet. The hand-written shapes that
client methods return (`UserShape`, `SpaceShape`, `BoardShape`, `FieldShape`
and the others) accept any string in those positions. Type data read from the
API with the shapes, and use the generated schemas when you need the
contract's literal definition.

The SDK never generates an idempotency key. A key you pass is forwarded as the
`Idempotency-Key` header. It must be printable ASCII (U+0020 to U+007E), not
blank, and without spaces around it, which HTTP drops: any other key, in a call's
parameters or options, in `client.request` or in a dry run, is refused with a
`TypeError` that does not quote it, before the request interceptor runs and
before any request. HTTP itself also allows a tab, DEL and U+0080 to U+00FF in
a header, but clients do not agree on the bytes they send for them. The same
rule applies to an `Idempotency-Key` supplied through `headers`, where a blank
value removes the header and a value there takes precedence over
`idempotencyKey`, and to one that a request interceptor sets, where an empty
value is sent empty. A `Headers` object takes the spaces around a value off
before the SDK reads it. On 2026-11-29 Plaky was observed not
to deduplicate on it: two `POST` requests that carried one key created two
comments. The SDK therefore never retries a write, with or without a key. Treat
the key as a request identifier for your own records, not as permission to
replay a mutation.

```ts
await client.items.create(
  {
    spaceId: 123,
    boardId: 456,
    body: { title: "SDK smoke" },
  },
  { idempotencyKey: "import-123" },
);
```

## Pagination

List helpers return pages. Iterators walk pages for you.

```ts
for await (const item of client.items.iterate({ spaceId: 123, boardId: 456, pageSize: 100 })) {
  console.log(item.title);
}

const first = await client.spaces.iterate().firstPage();
const all = await client.spaces.iterate({ limit: 500 }).toArray();
```

## Search and export workflows

`searchItemsDetailed(client, ...)` scans at most 200 items by default and
returns `{ data, scanned, matched, complete, truncated, continuation?, nextPage? }`.
`complete` and `truncated` are mutually exclusive; pass `continuation` back as
`cursor` to continue an exact page/index scan. The deprecated `searchItems()`
compatibility wrapper returns only the matched array.

`exportItems(client, { format: "csv" })` emits deterministic spreadsheet-safe
CSV by default, including formula protection for headers and string cells. Set `csvSafety: "raw"` only for a trusted downstream consumer
that explicitly needs leading formula characters unchanged.

For bounded exports, use `iterateItemExportChunks` or `readItemExportChunk`.
Each chunk reports UTF-8 `bytes`, `returned`, `complete`, `truncated`, and an
exact `nextCursor`; JSONL is emitted one item per line and CSV freezes its
header from the ItemResponse properties, board fields, and fields on page one.
For a resumable CSV export, save both `nextCursor` and `csvSchema` from the
chunk. Pass them back as `cursor` and `csvSchema` to retain the original
columns across board changes. A populated unknown column raises
`PlakyCsvSchemaChangeError` with the row’s page and index. Legacy `exportItems`
and `workspaceMap` retain materialization caps of 10,000 records and 16 MiB and
throw an explicit limit error instead of returning an incomplete result.

## Retries

Retries are conservative. Only `GET` requests can retry; writes remain
single-attempt even when an idempotency key is present, because Plaky was
observed on 2026-11-29 not to deduplicate on the forwarded `Idempotency-Key`
header. `Retry-After` is respected for rate limits and retryable server
responses.

```ts
const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
  maxRetries: 2,
});
```

## Timeouts

The default timeout is 30 seconds. Override it globally or per request.

```ts
const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
  timeoutMs: 30_000,
});

await client.spaces.get(123, { timeoutMs: 5_000 });
```

## Request rate

Plaky documents a limit of 200 requests per user and minute. A client with a
rate spaces its requests evenly and stays below it.

```ts
const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
  requestsPerMinute: 180,
});
```

A request waits for its turn before every attempt, retries included, and its
timeout starts after the wait. Its path, its query and its JSON body are sent as
they were when the call was made. A raw body (`URLSearchParams`, `FormData`, an
`ArrayBuffer`) is not copied. An abort during the wait sends nothing, and the
turn is not given back. A request that is refused for a header takes a turn, one
refused for its path, query or body does not. A turn comes before the key and
header providers and the request interceptor, so when one of these is slow two
requests can leave closer together. A client made with `withOptions` shares the
turns unless it is given a rate of its own. Nothing is shared between clients
made apart or between processes. Without the option no request waits.

## Response limits

Buffered success and error bodies default to 16 MiB and may be configured up to
the 64 MiB hard ceiling. Explicit streaming responses are not buffered.

```ts
const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
  maxResponseBytes: 8 * 1024 * 1024,
});
```

## Cancellation

Pass an `AbortSignal` per request.

```ts
const controller = new AbortController();
await client.spaces.list(undefined, { signal: controller.signal });
```

A call whose signal is aborted already and whose path, query or body is refused
rejects with the refusal, not with `PlakyAbortError`. Nothing is sent either way.

## Errors

```ts
import {
  PlakyApiError,
  PlakyCsvSchemaChangeError,
  PlakyRateLimitError,
  PlakyReadOnlyError,
  PlakyTimeoutError,
  PlakyUnexpectedStatusError,
} from "plaky115";

try {
  await client.spaces.get(999999);
} catch (error) {
  if (error instanceof PlakyRateLimitError) {
    console.log(error.retryAfterMs);
  }

  if (error instanceof PlakyTimeoutError) {
    console.log("timed out");
  }

  if (error instanceof PlakyUnexpectedStatusError) {
    console.log(error.status, error.method, error.requestId);
  }

  if (error instanceof PlakyReadOnlyError || error instanceof PlakyCsvSchemaChangeError) {
    console.log(error.message);
  }

  if (error instanceof PlakyApiError) {
    console.log(error.toJSON());
  }
}
```

`PlakyApiError.body` is non-enumerable and `toJSON()` redacts credentials and
sanitizes request metadata. Undocumented 2xx write responses (such as HTTP 202)
throw `PlakyUnexpectedStatusError` rather than assuming completion.

Error messages, `problem`, `code`, `requestId` and error causes are redacted
twice: every value shaped like a Plaky API key, and the exact key the request
was sent with, whatever its format. A request holds its key until it settles,
so what it produces is redacted however many other keys the process uses
meanwhile. `redact` and `redactRecord` called on their own have no request to
ask: they know the 64 most recently used keys of other formats. A key shorter
than 8 characters is not tracked. `body` and `headers` hold the raw response
and are not redacted, so do not log them.

`redactRecord(value, { keepNames, keepValues })` leaves a property name that is
exactly in `keepNames`, and a string value that is exactly in `keepValues`, as
it is. List only constants your own code writes, such as the field names of a
result envelope, so that a key equal to one of those words cannot rename a
field every result has. Text that merely contains a listed word is redacted.

`error.problem` is the normalized body. `problem.family` is `domain` for
`{ errorCode, errorLabel, message, status }`, `validation` when the body lists
`violations`, `rfc7807` for problem details, `legacy` for a bare `message` or
`error`, and `unknown` for an empty or non-JSON body.

## Request IDs

`PlakyApiError` includes `requestId` when the API returns one. Use
`requestWithResponse()` when successful responses also need metadata.

```ts
const response = await client.requestWithResponse<{ ok: boolean }>({
  method: "GET",
  path: "/v1/public/spaces",
});

console.log(response.status);
console.log(response.requestId);
console.log(response.data);
```

## Custom Fetch

Inject `fetch` for tests, edge runtimes, custom agents, or instrumentation. A
custom implementation remains inside the caller's trust boundary and must
preserve TLS, manual redirect handling, cancellation, and response limits.

```ts
const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
  fetch: globalThis.fetch,
});
```

## Custom Headers

Headers can be static or async. Per-request headers override client headers.
An empty string deletes an inherited header.

A header value with a control character other than tab, or a name or value the
platform refuses, is a `TypeError` before the request is dispatched, wherever
the header comes from (client, call or request interceptor). The message never
quotes the value.

```ts
const client = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
  headers: async () => ({ "X-App-Name": "billing-importer" }),
});

await client.spaces.get(123, { headers: { "X-Request-Name": "space-load" } });
```

## Low-Level Request Escape Hatch

Use this for an endpoint before a resource helper exists. It still uses the SDK
transport: auth, retries, timeout, cancellation, errors, and response parsing.

```ts
const data = await client.request<{ data: unknown[] }>({
  method: "GET",
  path: "/v1/public/spaces",
});

const response = await client.requestWithResponse({
  method: "GET",
  path: "/v1/public/spaces",
});
```

## TypeScript

OpenAPI schema types are generated into `sdk/src/generated/types.ts` and used as
infrastructure. The public SDK surface is exported from `plaky115`.

```ts
import type { PlakyApiResponse, SpaceShape } from "plaky115";
```

Comment responses expose both `content` (the API response field) and `text`
(kept for compatibility with existing SDK examples).

## Package Contents

The npm package publishes `LICENSE`, `README.md`, `package.json`, and `esm/`. Source files,
tests, type tests, local plans, and generated SDK operation modules are not
published.

## Versioning

This package is unofficial. Treat minor releases as the place for SDK surface
additions and patch releases as bug fixes.

## License

MIT — see the bundled `LICENSE` file.

## See Also

- [Repository README](https://github.com/apet97/plaky115#readme)
- [SECURITY.md](https://github.com/apet97/plaky115/blob/main/SECURITY.md) — API-key handling, transport, and the destructive-operation model
- [docs/api-behavior.md](https://github.com/apet97/plaky115/blob/main/docs/api-behavior.md) — verified wire behavior
- [examples/](https://github.com/apet97/plaky115/tree/main/examples) — runnable SDK, CLI, and MCP examples
