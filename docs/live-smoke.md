# Live Smoke

Use only environment variables for secrets. Do not put API keys in commands,
files, screenshots, or logs.

## Automated Sweep

The GET-only sweep is safe for read authorization and never constructs a write:

```bash
npm --prefix sdk run build
npm run live:read
```

It covers all 18 documented GET operations on direct API and SDK surfaces.
`getItemFile` and `getItemFileDownload` report `SKIP_PREREQUISITE` when no file
exists; the sweep never creates one. Signed URLs are checked only in memory and
never emitted. Inject the API key through the environment without placing its
value in shell history. The undocumented `/workspaces/<id>` route is never used.

Run the mutation-capable sweep only with separate sacrificial authorization:

```bash
export PLAKY115_API_KEY=...
export PLAKY115_SMOKE_SPACE_ID=...
export PLAKY115_SMOKE_BOARD_ID=...
export PLAKY115_SMOKE_ALLOW_ARCHIVE=1
npm run live:sweep
```

`PLAKY115_SMOKE_ALLOW_ARCHIVE=1` is an explicit acknowledgement that the sweep
will create, archive, and then delete one empty run-owned group per enabled
surface. Plaky has no public unarchive endpoint. Use only a sacrificial board,
and do not start another run if deletion of an archived group reports an exact
artifact ID; remove that artifact first.

The API, SDK, CLI, and MCP sections each cover Item Group list/get/create/update/
archive/delete plus item-file upload/list/get/download/update/delete. Each surface
moves its own marked item into its own marked group, clears its subscribers and
reads both lists back before deleting the item and group. Each move and subscriber
replacement has one attempt per exact item ID. The upload
fixture is a short in-memory text value. Raw API, SDK, and CLI file listings must
remain arrays; MCP returns its documented structured `data` envelope. Download
links are validated in memory as non-empty HTTPS URLs with numeric expiry, but
only `urlPresent: true` and the expiry are included in the summary.

Each section also takes its own marked item and comment through
`updateItemField`, `updateItemFields`, `updateItemComment`,
`replaceCommentReactions`, and `deleteItemComment`, with one attempt per exact
item or comment ID and a read-back after every write:

- The field is the first board field of type `NUMBER`, else `STRING`, else
  `RICH_TEXT`. `updateItemField` writes `{"value": ...}` to its key and
  `updateItemFields` writes a second value; the item is read back each time.
- `updateItemFields.rejected` is a safe failure probe. It sends the valid field
  together with one unknown field key, requires HTTP 400, and reads the item
  back to prove that the valid field kept its previous value. The SDK must
  throw `PlakyApiError` with status 400, the CLI must exit non-zero with a
  `--json` error envelope, and MCP must return an `isError` result whose
  receipt is `failed`, attempted, not retryable, and `mayHaveCommitted: false`.
- The comment update must change `content` and set `updatedAt` in the thread,
  on every surface; each section reports the second check as
  `updateItemComment.updatedAt`. Reactions are replaced with one `1f44d` entry
  and then with an empty list. The deleted comment must be absent from the
  thread.
- The MCP section makes these checks through the raw tools with
  `includeRaw: true`, because their default results are compact. It selects
  the field from `plaky_get_board` (`tool plaky_get_board fields`), reads the
  item back with `plaky_get_item` (`tool plaky_get_item fields`), requires
  `plaky_update_item_field` to return the stored value and
  `plaky_update_item_fields` to return the item's fields, requires
  `plaky_update_item_comment` to return `updatedAt`, and reads the thread from
  `plaky_list_item_comments`. `plaky_find` with `includeRaw` must show the same
  value as the raw read (`tool plaky_find item fields`).
- SDK, CLI, and MCP then prove a curated dry run followed by one explicit
  execution on the same item: `bulkUpdateItems` with `dryRun: true` then
  `false`; `items-bulk-update --file` with and without `--dry-run`; and
  `plaky_plan_mutation` for `items.updateFields`, then
  `plaky_execute_mutation_workflow` with the planned input by default and with
  `dryRun: false`. The item is read back after each step. The in-process SDK
  and MCP steps also count dispatched non-GET requests: zero for the dry run
  and exactly one for the execution. The CLI creates its comment with
  `comments-add` and sets the reaction with `reactions-replace`, both executed.
  It previews the bulk update from a JSON array and executes it from one JSON
  object on a line.
- The CLI tries the key with `doctor --check`, and the MCP section reads
  `boards.describe` and `items.get`.

A board without a `NUMBER`, `STRING`, or `RICH_TEXT` field reports the field
steps, including the curated update, as `SKIP_PREREQUISITE`; the sweep never
creates or guesses a field, and the comment and reaction steps still run. Every
section must select the same field as the first one, so a surface that reads
the board differently fails the run instead of skipping.

`SKIP_UNSUPPORTED` marks a check that the sweep cannot make through a surface,
so it is not counted as a pass. A passing run always reports three such
entries: `deleteItemComment.emptyBody` on SDK, CLI, and MCP, each with
`surfaceDiscardsVoidBody: true`. The SDK resolves a void operation to
`undefined`, and the CLI and MCP print an `ok` receipt, so none of them hands
the response body to its caller. Only the direct API section asserts that the
comment delete returned an empty body.

Two more can appear on MCP, depending on the board:

- `tool plaky_get_board fields` with `rawOmitted: true`, when the board payload
  is over the 128 KiB raw bound. The sweep then selects the field from a direct
  API board read.
- `tool plaky_find item fields`, when the `plaky_find` payload carries no field
  values. The read-back through `plaky_get_item` is still made.

Preflight validates the key presence, numeric space/board IDs, archive
acknowledgement, and every enabled SDK/CLI/MCP build before the first API
mutation. A failed preflight exits without creating remote data. The final
stdout line is one JSON object: each operation contains a fixed surface,
operation, and status (`ok`, `SKIP_PREREQUISITE`, or `SKIP_UNSUPPORTED`) plus
numeric counts/IDs and booleans only. Workspace
titles, names, comments, file content, email addresses, response bodies, API
keys, and signed URLs are not serialized. Failure output is also JSON and
contains only `status`, an HTTP status when known, and the exact numeric
artifact ID when manual cleanup is required.

The script creates one UUID per run and prefixes every artifact with the exact
marker `smoke:plaky115:<uuid>:`. Its in-memory ledger records each created group,
item, comment, and file by surface, operation, and ID. Cleanup deletes known
children before parents, scans every listable resource family to recover a
create response that was lost, and performs a final rescan. It never deletes a
generic `smoke:` prefix or an artifact owned by another run.

When SDK, CLI, or MCP sweeps are enabled, missing builds are hard failures rather
than skipped sections. GitHub Actions serializes runs targeting the same
space/board without cancelling a run during cleanup; different targets remain
independent. SIGINT and SIGTERM share the same in-flight cleanup promise and do
not exit until it settles. Cleanup treats HTTP 404 as already absent, continues
after other failures, exhausts pagination, and fails if the final rescan finds a
leftover. A successful sweep ends with zero artifacts for its exact run marker.

## Manual Read Checks

```bash
export PLAKY115_API_KEY=...

cd cli
go build -o plaky115 ./cmd/plaky115
./plaky115 doctor
./plaky115 raw list-users --page-size 5
./plaky115 raw list-spaces --page-size 5
./plaky115 raw list-teams --page-size 5
```

Pick the first writable `spaceId` and `boardId` from the read output:

```bash
./plaky115 raw list-boards --space-id "$SPACE_ID" --page-size 5
./plaky115 raw list-items --space-id "$SPACE_ID" --board-id "$BOARD_ID" --page-size 5
./plaky115 workspace-map
```

## Manual Write Checks

Only run these in a workspace where sacrificial data is allowed. Start with
dry-run plans:

```bash
TITLE="plaky115 smoke $(date +%Y%m%d-%H%M%S)"
./plaky115 items-create-simple \
  --space-id "$SPACE_ID" \
  --board-id "$BOARD_ID" \
  --title "$TITLE" \
  --dry-run
```

Remove `--dry-run` only in a sacrificial workspace. Capture the created item ID
from the response, then:

```bash
./plaky115 comments-add \
  --space-id "$SPACE_ID" \
  --board-id "$BOARD_ID" \
  --item-id "$ITEM_ID" \
  --text "plaky115 smoke comment" \
  --dry-run

cat > /tmp/plaky115-updates.json <<JSON
[
  {
    "spaceId": "$SPACE_ID",
    "boardId": "$BOARD_ID",
    "itemId": "$ITEM_ID",
    "body": { "Status": "Done" }
  }
]
JSON

./plaky115 items-bulk-update --file /tmp/plaky115-updates.json --dry-run
```

After confirming the IDs are sacrificial, clean up with the raw delete command:

```bash
./plaky115 raw delete-item \
  --space-id "$SPACE_ID" \
  --board-id "$BOARD_ID" \
  --item-id "$ITEM_ID" \
  --confirm
```

Rotate the API key after smoke testing if the key was exposed outside an
approved secret store.
