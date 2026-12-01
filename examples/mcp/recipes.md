# MCP recipes

The MCP server exposes curated workflow tools and one generated raw tool per
Plaky operation. Use a client supporting protocol revision `2026-07-28`. Start in curated mode:

```bash
npx --yes plaky115-mcp --mode curated --scope read
```

Set `PLAKY115_API_KEY` in the host environment. Real workspaces are
account-prefixed; set `PLAKY115_BASE_URL=https://<account>.api.plaky.com` when
the generic host does not route.
When both are supplied, `--server-url` takes precedence over
`PLAKY115_BASE_URL`, which takes precedence over the SDK default. Invalid
explicit origins fail closed.

With no flags, the server already defaults to `--mode curated --scope read`.
Mount the full raw/write surface only when the host needs it:

```bash
npx --yes plaky115-mcp --mode all --scope read --scope write --scope destructive
```

## Scopes and modes

- `--mode curated` exposes the curated tools below.
- `--mode generated` exposes one raw tool per operation.
- `--mode all` exposes both.
- `--scope read` for read-only, `--scope write` to allow mutations, `--scope
  destructive` for deletes, archives and subscriber replacement.
- The `destructiveHint` annotation is a separate, wider signal. It is `false`
  only for the four tools that add a record (`plaky_create_item`,
  `plaky_create_item_comment`, `plaky_create_item_group` and
  `plaky_upload_item_file`). Every tool that overwrites, moves, archives or
  deletes carries `true`, including field, comment, group and file updates
  that need only `--scope write`. The host decides whether to confirm a call
  from the annotation; the server enforces only the scopes. See
  `../../SECURITY.md`.

## Curated tools

- `plaky_workspace_context` - summarize spaces, boards, and key entities.
- `plaky_search_docs` - search the bundled API/usage docs.
- `plaky_find` - find spaces, boards, items, groups, users, or teams by text.
- `plaky_plan_mutation` - preview a mutation payload before running it.
- `plaky_execute_read_workflow` - read a board's fields and options, an item and
  its field values, subscribers, comments, or an export.
- `plaky_execute_mutation_workflow` - preview a mutation, or pass `dryRun: false` to execute.

Start at the read-only resource `plaky://docs/index` to browse operations, workflows and guides.

## Change a field safely

Pass each object to MCP `tools/call`. Read what the fields of the board accept,
preview the change, run it with the `input` the preview returned, and read the
item back.

```json
{"name":"plaky_execute_read_workflow","arguments":{"workflowId":"boards.describe","input":{"spaceId":123,"boardId":456}}}
```

```json
{"name":"plaky_execute_mutation_workflow","arguments":{"workflowId":"items.updateFields","input":{"spaceId":123,"boardId":456,"updates":[{"itemId":789,"body":{"status-1":"Done"}}]},"dryRun":true}}
```

```json
{"name":"plaky_execute_mutation_workflow","arguments":{"workflowId":"items.updateFields","input":{"spaceId":"123","boardId":"456","updates":[{"itemId":"789","body":{"status-1":"Done"}}]},"dryRun":false}}
```

```json
{"name":"plaky_execute_read_workflow","arguments":{"workflowId":"items.get","input":{"spaceId":123,"boardId":456,"itemId":789}}}
```

## Move and subscription workflows

Pass each object to MCP `tools/call`. Replace the example IDs with IDs from
your board. The first call needs read scope. The move preview also needs write
scope. Subscriber replacement requires read, write and destructive scopes.

```json
{"name":"plaky_execute_read_workflow","arguments":{"workflowId":"items.getSubscriptions","input":{"spaceId":123,"boardId":456,"itemId":789}}}
```

```json
{"name":"plaky_execute_mutation_workflow","arguments":{"workflowId":"items.moveToGroup","input":{"spaceId":123,"boardId":456,"itemId":789,"itemGroupId":321},"dryRun":true}}
```

```json
{"name":"plaky_execute_mutation_workflow","arguments":{"workflowId":"items.overrideSubscriptions","input":{"spaceId":123,"boardId":456,"itemId":789,"userIds":["9007199254740993"],"teamIds":[]},"dryRun":true}}
```

## Example prompts

- "Map my Plaky workspace and list the boards in each space."
  -> the assistant calls `plaky_workspace_context`.
- "Find items mentioning 'invoice' on board 456 in space 123."
  -> the assistant calls `plaky_find`.
- "Plan adding a comment to item 789 but do not run it yet."
  -> the assistant calls `plaky_plan_mutation`.

Ordinary tool results include redacted JSON text plus a `structuredContent`
object. Bounded export results use a short summary as text and put the bounded
chunk in `structuredContent`. Known Plaky API failures return `isError: true`
with structured error details.

## Item Group and file raw recipes

Start with `--mode generated --scope read` for the list/get/download tools. The
host can pass each line separately to `tools/call`:

```jsonl
{ "name": "plaky_list_item_groups", "arguments": { "spaceId": 123, "boardId": 456, "page": 1, "pageSize": 100 } }
{ "name": "plaky_get_item_group", "arguments": { "spaceId": 123, "boardId": 456, "itemGroupId": 321 } }
{ "name": "plaky_list_item_files", "arguments": { "spaceId": 123, "boardId": 456, "itemId": 789 } }
{ "name": "plaky_get_item_file", "arguments": { "spaceId": 123, "boardId": 456, "itemId": 789, "itemFileId": 654 } }
{ "name": "plaky_get_item_file_download", "arguments": { "spaceId": 123, "boardId": 456, "itemId": 789, "itemFileId": 654 } }
```

Raw results are compact. Pass `includeRaw: true` to get the original payload
as `raw`, for example an item's field values or a board's field definitions.
If a list answers `rawOmitted: true`, repeat it with a smaller `pageSize`:

```jsonl
{ "name": "plaky_get_board", "arguments": { "spaceId": 123, "boardId": 456, "includeRaw": true } }
{ "name": "plaky_get_item", "arguments": { "spaceId": 123, "boardId": 456, "itemId": 789, "expand": ["fields"], "includeRaw": true } }
{ "name": "plaky_list_items", "arguments": { "spaceId": 123, "boardId": 456, "expand": ["fields"], "page": 1, "pageSize": 25, "includeRaw": true } }
```

The download result is a short-lived bearer capability. Ask the host to use it
for the immediate user request only; never paste it into logs or ask the server
to follow it.

Mutation examples require `--scope write`; archive/delete additionally require
`--scope destructive`. Every line except the create and the upload carries
`destructiveHint: true`:

```jsonl
{ "name": "plaky_create_item_group", "arguments": { "spaceId": 123, "boardId": 456, "body": { "title": "Review", "color": "#3366FF", "ranking": "0|hzzzzz:" } } }
{ "name": "plaky_update_item_group", "arguments": { "spaceId": 123, "boardId": 456, "itemGroupId": 321, "body": { "title": "Reviewed", "color": "#3366FF", "ranking": "0|hzzzzz:" } } }
{ "name": "plaky_archive_item_group", "arguments": { "spaceId": 123, "boardId": 456, "itemGroupId": 321 } }
{ "name": "plaky_delete_item_group", "arguments": { "spaceId": 123, "boardId": 456, "itemGroupId": 321 } }
{ "name": "plaky_upload_item_file", "arguments": { "spaceId": 123, "boardId": 456, "itemId": 789, "fileBase64": "aGVsbG8K", "fileName": "note.txt", "contentType": "text/plain" } }
{ "name": "plaky_update_item_file", "arguments": { "spaceId": 123, "boardId": 456, "itemId": 789, "itemFileId": 654, "body": { "name": "renamed.txt" } } }
{ "name": "plaky_delete_item_file", "arguments": { "spaceId": 123, "boardId": 456, "itemId": 789, "itemFileId": 654 } }
```

MCP upload accepts base64 only, with no local path input. The SDK uses `Blob`
and the CLI streams a file or stdin instead.

## HTTP transport

The server can listen on loopback HTTP instead of stdio. The bearer token is a
separate secret from the API key; keep both in the environment.

```bash
export PLAKY115_API_KEY=...
export PLAKY115_MCP_HTTP_TOKEN="$(openssl rand -hex 32)"
npx --yes plaky115-mcp --transport http
```

The server prints `http://127.0.0.1:3115/mcp mode=curated scopes=read` on
stderr. From a second shell with the same token, list the mounted tools. Each
request is a self-contained `POST` that repeats the protocol revision and
method in headers; a `tools/call` request also needs `Mcp-Name: <tool name>`.

```bash
curl --silent --show-error http://127.0.0.1:3115/mcp \
  -H "Authorization: Bearer $PLAKY115_MCP_HTTP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: tools/list" \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
```

A Node.js client built on `@modelcontextprotocol/client` sends those headers
itself:

```js
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const client = new Client({ name: "example", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:3115/mcp"), {
  requestInit: { headers: { authorization: `Bearer ${process.env.PLAKY115_MCP_HTTP_TOKEN}` } },
}));
console.log((await client.listTools()).tools.map(tool => tool.name));
await client.close();
```

Over HTTP a request body is limited to 4 MiB, so a base64 upload is limited to
about 3 MiB of decoded content. Limits, remote binding and the trust boundary
are in the [MCP guide](../../mcp-server/README.md#http-transport) and
[SECURITY.md](../../SECURITY.md#mcp-http-transport).
