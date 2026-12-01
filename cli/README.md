# plaky115 CLI

[![GitHub release](https://img.shields.io/github/v/release/apet97/plaky115?display_name=tag&sort=semver)](https://github.com/apet97/plaky115/releases)
[![Go 1.26](https://img.shields.io/badge/go-1.26-00ADD8?logo=go&logoColor=white)](go.mod)
[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](../LICENSE)

Unofficial Go/Cobra CLI for the Plaky public API. Curated commands live at the
top level; raw OpenAPI-shaped commands live under `raw`. Not affiliated with,
endorsed by, or sponsored by Plaky or CAKE.com.

## Auth

```bash
export PLAKY115_API_KEY=...
```

`PLAKY115_API_KEY_AUTH` remains a compatibility fallback. `--api-key-stdin`
reads exactly one non-empty line for one-shot use. The legacy `--api-key` flag
is deprecated because argv may be visible in shell history and process lists;
it still works, a command that reads it prints a warning on stderr, and it will
be removed in a later major release. Real Plaky
workspaces are account-prefixed; pass
`--server-url https://<account>.api.plaky.com` when the default
`https://api.plaky.com` host does not route for your workspace.

## Install

Linux or macOS:

```bash
version=v2.0.0
curl -fsSLo install-plaky115.sh "https://raw.githubusercontent.com/apet97/plaky115/${version}/cli/scripts/install.sh"
less install-plaky115.sh
PLAKY115_VERSION="$version" bash install-plaky115.sh
```

Windows with PowerShell 7.2+ (`pwsh`)

```powershell
$version = "v2.0.0"
Invoke-WebRequest "https://raw.githubusercontent.com/apet97/plaky115/$version/cli/scripts/install.ps1" -OutFile install-plaky115.ps1
Get-Content install-plaky115.ps1
$env:PLAKY115_VERSION = $version
./install-plaky115.ps1
```

Both installers download the archive and `checksums.txt` from the same exact
release with HTTPS-only bounded redirects/timeouts, verify SHA-256 before
extraction, reject unsafe/non-regular archive entries, and atomically replace an existing
binary after staging it in the install directory, with a recoverable backup. Set
`PLAKY115_VERSION` to a specific `v*` tag or leave it unset for the latest
release. The reviewed installer limits are recorded in
`../scripts/installer-limits.json` and checked against both implementations.

## Discover

```bash
plaky115 commands
plaky115 commands items-export
plaky115 skill
plaky115 doctor --check --format json
plaky115 fields-list --space-id 123 --board-id 456
```

`commands` prints JSON, needs no key and sends nothing. Without a name it lists
every command with its effect (`local`, `read`, `write` or `destructive`), the
API operations it calls, the global flags and the exit statuses. With a name it
describes that command: its flags with their type, default, accepted values and
whether they are required, and what it reads from stdin. `skill` prints the
agent skill of this version, as a `SKILL.md`. `fields-list` states for each
field of a board its key, its type, whether it can be written and a value it
accepts.

`doctor` prints the configuration and where the key comes from, never the key
as it was given. In the server URL the key is replaced as in error text, so a
form of it that the URL has instead, such as `%20` for a space, is printed. An
argument spelled like `--api-key` counts as a key there. `--check` sends one
read with the key: `apiKeyAccepted` is `yes`, or `no` when the API answered 401
or 403, and is left out when the request failed for another reason. The exit
status is that of the read.

`completion` writes a script for bash, zsh, fish or PowerShell. It also
completes the values of a flag that accepts a fixed set, such as `--format`,
`--type` and `--expand`.

## Curated Commands

```bash
plaky115 doctor
plaky115 workspace-map
plaky115 find --type space --query "ops"
plaky115 find --type board --space-id 123 --query "roadmap"
plaky115 find --type item --space-id 123 --board-id 456 --query "invoice"
plaky115 fields-list --space-id 123 --board-id 456
plaky115 items-export --space-id 123 --board-id 456 --format csv
plaky115 items-create-simple --space-id 123 --board-id 456 --title "New item" --subscribed-user-id 42 --subscribed-team-id 7 --dry-run
plaky115 items-move-to-group --space-id 123 --board-id 456 --item-id 789 --item-group-id 321 --dry-run
plaky115 items-get-subscriptions --space-id 123 --board-id 456 --item-id 789
plaky115 items-override-subscriptions --space-id 123 --board-id 456 --item-id 789 --team-id 42 --dry-run
plaky115 comments-add --space-id 123 --board-id 456 --item-id 789 --text "Note" --dry-run
plaky115 comments-thread --space-id 123 --board-id 456 --item-id 789
plaky115 reactions-replace --space-id 123 --board-id 456 --item-id 789 --comment-id 321 --body '{"reactions":[{"value":"1f44d"}]}' --dry-run
plaky115 items-bulk-update --file updates.json --dry-run
plaky115 items-bulk-update --file updates.jsonl --requests-per-minute 180

plaky115 item-groups-list --space-id 123 --board-id 456
plaky115 item-groups-create --space-id 123 --board-id 456 --title "Backlog" --color '#5b8def' --ranking m --dry-run
plaky115 item-groups-archive --space-id 123 --board-id 456 --item-group-id 321 --dry-run
plaky115 item-groups-archive --space-id 123 --board-id 456 --item-group-id 321 --confirm

plaky115 item-files-list --space-id 123 --board-id 456 --item-id 789
plaky115 item-files-upload --space-id 123 --board-id 456 --item-id 789 --file ./report.pdf --content-type application/pdf
printf 'contents' | plaky115 item-files-upload --space-id 123 --board-id 456 --item-id 789 --file - --filename note.txt --content-type text/plain
plaky115 item-files-download-link --space-id 123 --board-id 456 --item-id 789 --item-file-id 654
```

`workspace-map`, `find`, and `item-groups-list` retain their compatibility
behavior. `items-export` streams one API page at a time and never spools the
workspace to a temporary file. Use `--max-items`, `--max-bytes`, `--page`,
`--page-index`, and `--page-size` to bound or resume an export; a cap returns an
error containing `next-page` and `next-index`, and with `--json` the envelope
adds `"category":"truncated"` and `"continuation":{"page":N,"index":M}`. A real item
group archive requires `--confirm`; `--dry-run` prints its plan without writing.
`item-files-upload` streams a path or stdin in one attempt. It accepts an optional
`--idempotency-key`. The download-link command prints the API's short-lived URL
and expiry metadata but never follows or downloads the remote bytes; error paths
suppress response bodies and diagnostic details, and callers must handle the
URL as a bearer capability without persisting it in logs.

Both subscriber flags are repeatable. Omit them to use the board’s creation defaults. Replacing subscriptions sends both lists.
Use `--clear` to empty both lists and `--confirm` to apply a replacement.
`items-bulk-update` reads a JSON array, or one JSON object per line, from a file
or with `--file -` from stdin. Blank lines and CRLF are accepted, and an error in
a line names it. An input that starts with `{` is read line by line, so an object
must be on one line.
Bulk update checks every entry before it writes anything, then sends the
entries in order and continues past a failed one: an entry answered with an
error does not stop the entries after it. It writes an ordered JSON report with
one row per entry (`status` is `completed`, `failed`, `ambiguous`,
`unattempted`, or `dry-run`) and exits nonzero when any entry is not completed;
[Exit Status and Errors](#exit-status-and-errors) states which status.

Item search accepts `--limit` (default 200) and reports `data`, `scanned`,
`matched`, and `truncated`. Resume a truncated search by passing
`continuation.page` to `--page` and `continuation.index` to `--page-index`. CSV
export is deterministic, fetches board field definitions before writing, and defaults to `--csv-safety spreadsheet`, which
neutralizes leading formula characters in headers and string cells. Use `--csv-safety raw`
only for a trusted consumer that explicitly requires the unmodified strings.
The CSV columns are the top-level item keys, sorted, followed by one column per
board field. The item's `fields` array is not a column of its own: the
per-field columns carry it. The documented top-level keys are always printed,
empty where an item does not state one.

Generated raw commands cover the remaining exact group/file operations:
`get-item-group`, `update-item-group`, `delete-item-group`, `get-item-file`,
`update-item-file`, `get-item-file-download`, and `delete-item-file`. Raw JSON
writes require `--body`; raw deletes require `--confirm`.

## Raw Commands

```bash
plaky115 raw list-spaces --page 1 --page-size 100
plaky115 raw list-boards --space-id 123 --page 1 --page-size 100
plaky115 raw list-items --space-id 123 --board-id 456 --page 1 --page-size 100
plaky115 raw get-item --space-id 123 --board-id 456 --item-id 789
plaky115 raw create-item --space-id 123 --board-id 456 --idempotency-key import-123 --body '{"title":"New item"}'
plaky115 raw update-item-fields --space-id 123 --board-id 456 --item-id 789 --body @payload.json
printf '{"title":"stdin"}' | plaky115 raw create-item --space-id 123 --board-id 456 --body @-
```

Run `plaky115 raw --help` for all 35 operations. `plaky115 raw <operation> --help`
opens with the operation's description, the same text the raw MCP tool
carries, including the API behavior observed for it. The Go transport retries transient
GET failures up to twice by default. Set `--max-retries 0` to disable retries.
`--requests-per-minute N` (1 to 60000) spaces the requests of a command evenly,
retries included. The API documents a limit of 200 per user and minute. Two
commands that run at once do not share the rate, and without the flag nothing
waits.
Writes use one attempt on fresh connections and return an unexpected-status error
for undocumented 2xx statuses (such as HTTP 202). `--idempotency-key` forwards the
`Idempotency-Key` header and nothing more: Plaky was observed not to deduplicate
on it on 2026-11-29, and the CLI never retries a write. Stdin inputs (`--api-key-stdin`,
`--body @-`, and `--file -`) respect context cancellation and size bounds.

A raw `--body` (inline, `@file`, or `@-`) and every `items-bulk-update` entry
are checked before any request against the constraints the raw MCP tools
enforce: that required properties are there, the type of a required string and
its length counted in Unicode code points, IDs, and file names. What an optional
property holds (the title given to `create-item`, for example) is otherwise left
to the API. An `items-bulk-update` entry with a property other than `spaceId`,
`boardId`, `itemId` and `body` is refused. A body ID such as `itemGroupId`, `groupId`, `parentId`, or
`repliesToId` may be a JSON integer or a canonical digit string and is sent as
a JSON number with every digit intact, including values above 2^53. An array of
IDs (`subscribedUserIds` and `subscribedTeamIds` on `create-item`, `userIds` and
`teamIds` on `override-subscriptions`) follows the same rule for every element:
one element that is not an ID refuses the whole body, `null` in place of the
array is refused, `[]` is sent as `[]`, and duplicates and order are sent as
written. The `name` in an `update-item-file` body follows the upload file-name
rule: not empty, not `.` or `..`, no `/`, `\`, or control character, and at most
255 UTF-8 bytes.

The CLI reads the JSON text itself, where a raw MCP tool receives the value its
client's JSON parser built from that text. The body text may be at most 16 MiB
and nested at most 128 levels deep, and no object in it may state a key twice.
A number that is not an ID is sent with the digits as written (`1.50` stays
`1.50`), and a number whose value is outside the range of a double (`1e400`,
`-1e999`) is refused before any request, as raw MCP and the SDK refuse it. An empty value of
a flag that can be repeated (`--emails ""`, `--expand ""`, `--user-id ""`) is
refused, so a quoted unset shell variable cannot stand for "no filter" or "no
subscribers". The cross-surface parity table
(`scripts/test-cross-surface-parity.mjs`) compares each raw command with its
raw MCP tool and states every case in which the two differ: an integer beyond
2^53 - 1 written as a JSON number (`9007199254740993`, `-9007199254740993`,
`1e21`), which raw MCP receives already rounded and refuses anywhere in a body,
and which the CLI sends with the digits as written, or as the exact integer
where it is an ID written in plain digits within int64 (pass such an ID to MCP
as a digit string, and such a value as a string where the API accepts one); an
object key `__proto__`, which the CLI sends as written and raw MCP refuses
wherever an object in the body has it; a repeated object key, which the CLI
refuses and raw MCP receives as the last value; nesting deeper than 128
levels, which the CLI refuses and the raw MCP tool does not; a body larger
than 16 MiB, which the CLI refuses and the raw MCP tool does not; a number
outside an ID that JavaScript would spell another way
(`1.0`, `1E2`, `100.00`, `-0`), which both send as the same number, the CLI as
written and raw MCP as `1`, `100`, `100` and `0`; a number outside an ID with
digits a double drops (`0.12345678901234567890123`, `1e-400`), which the CLI
sends as written and raw MCP as the nearest double, because it receives no
other (`0.12345678901234568`, `0`); a string that holds `<`, `>`,
`&`, U+2028 or U+2029, which both send as the same string, the CLI with those
five written as `\u` escapes; an object whose keys are not in sorted order,
which both send as the same object, the CLI with the keys sorted and raw MCP in
the order its client's object holds them; capital letters in the value of a
media type parameter (`name="Report.PDF"`), which the CLI sends as given and raw
MCP in lower case, because a JavaScript Blob carries it so; an empty entry in a list of plain
strings (`--emails ""`), which the CLI refuses and raw MCP sends as `emails=`.
In every other row of the table the two reach the same decision and send the
same request, compared as JSON text with the keys of each object sorted.

A curated write command applies the same check to the body
it builds before it prints a
`--dry-run` plan, so a preview fails with the same message and exit status as
execution would, and a printed plan shows the body that is sent. Every
integer flag, on raw commands and on curated ones (`--page`, `--page-index`,
`--page-size`, `--limit`, `--max-items`, `--max-bytes`, `--max-retries`,
`--requests-per-minute`),
accepts only a canonical decimal integer: `0x10`, `0b1`, `1_0`, `010`, and `+1`
are rejected.

An empty value given to a text flag, or a zero given to an integer flag, is
never read as if the flag had not been given. An empty value of a text flag
(`--idempotency-key ""`, `--filename ""`, `--content-type ""`, `--ranking ""`,
`--query ""`, `--server-url ""`, `--timeout ""`, `--user-agent ""`) is refused
before any request, on raw and curated commands alike, with
`--<flag>: an empty value is not allowed`. A quoted unset shell variable
therefore cannot stand for "no header", "the default name", "the public API" or
"every record". An unquoted one leaves no argument at all, and the next flag
would be taken as the value: a value that is the name of a flag of the same
command (`--title --dry-run`, also with `=...` behind the name, or `-h`) is
refused the same way. Text that only looks like a flag is sent as text. A value
of spaces alone, or with spaces around it, is refused for `--idempotency-key`
and `--user-agent`, because HTTP drops those spaces. A zero given to an integer flag is sent where it is a value of the
parameter (`--parent-id 0`, `--board-view-id 0`), refused where the range of
the flag excludes it (`--page 0`, `--page-size 0`, `--limit 0`,
`--max-items 0`, `--max-bytes 0`, `--requests-per-minute 0`), and means what the flag says for
`--page-index 0` (the first item, the default) and `--max-retries 0` (no
retry). `find` checks `--page`, `--page-index` and `--limit` for every
`--type`, although only an item search reads them.

A flag with a value that the chosen mode does not read is still accepted
without effect: `--space-id`, `--board-id`, `--page`, `--page-index` and
`--limit` on a `find` whose `--type` does not use them, `--csv-safety` with
`--format jsonl`, `--idempotency-key` under `--dry-run`, and `--max-retries`
on a write, which is never retried.

Text that is not well-formed Unicode is refused before any request and never
repaired. That covers a JSON body (inline, `@file`, `@-`, or an
`items-bulk-update` entry) whose string or property name has an escape in the
range U+D800 to U+DFFF outside a high-then-low pair, or bytes that are not
UTF-8, and a flag value with bytes that are not UTF-8 that would become a body
property, a query value, a path segment or an upload file name. The error says
what was found and where (a JSON pointer such as `$/title`, the query
parameter, or the request path) and never prints the value, and the exit status
is 1. `--idempotency-key` and the upload `--content-type` accept printable
ASCII only (U+0020 to U+007E). `--content-type` follows the SDK's rule: the
type and the parameter names are lower-cased, the spaces around them are
dropped, and every parameter is sent in the order and with the value given. (The
SDK and the MCP server send the file as a JavaScript `Blob`, which lower-cases
that value as well.) A value that is not `type/subtype` with `;name=value`
parameters, such as `text`, `attachment` or `text/plain;`, is refused.

## Exit Status and Errors

Data goes to stdout and diagnostics to stderr.

| Status | Meaning |
| --- | --- |
| `0` | Success, including `--dry-run` plans and help. |
| `1` | Any failure not listed below: usage, validation, configuration, or local I/O error; cancellation before a write was started; or an export stopped by `--max-items`/`--max-bytes`. |
| `3` | The API request failed: an HTTP error status, an unreachable host or timeout, or a response that could not be read or decoded or that breaks the response contract (for example a `boards` value that is not an array). No write is left in doubt. |
| `4` | A write was started and its outcome is unconfirmed (timeout, connection failure, cancellation, HTTP 408/429/5xx, an undocumented 2xx, or an unreadable or contract-breaking result). Check the item or the bulk report before retrying. |

A space whose ID `workspace-map` cannot use and a list that does not end within
10,000 pages have status `1`.

Status `4` is conservative: a write counts as started once it is handed to the
HTTP client, so a refused connection also reports `4`. Only a 4xx other than
408 and 429 proves a write was rejected, and that reports `3`.

`items-bulk-update` reports the worst outcome among its entries by the same
rule, read from the report rows:

| Batch outcome | Status |
| --- | --- |
| Every entry `completed`, or a `--dry-run`. | `0` |
| No entry was rejected by the API and none is `ambiguous`: an entry failed validation or the client could not be set up (nothing is sent), or the run was cancelled before it sent the next entry (that one and the rest are `unattempted`). | `1` |
| The API rejected at least one entry (`failed` with `attempted: true`) and no entry is `ambiguous`, whether the other entries completed or were rejected too. | `3` |
| At least one entry is `ambiguous`: its write was sent and has no confirmed outcome. | `4` |
| The report could not be written, because the reader of stdout had closed it for example, and at least one entry was sent and not rejected: what became of it is known only to the API. | `4` |

On macOS and Linux a command that sent no write and finds stdout closed by its
reader (`items-export ... | head`, `--help` too) ends silently with status
`141`, the status a shell gives a process that SIGPIPE ends. A command that sent a write reports its
outcome on stderr and by the statuses above.

A status of `1` or `3` therefore does not mean that nothing was written: the
rows with `status: "completed"` were applied.

Error text, in either format and in the `items-bulk-update` report, replaces
anything shaped like a Plaky API key with `[REDACTED_PLAKY_API_KEY]`. It also
replaces the exact configured key, whatever its shape, by the rule the SDK
uses: the key is trimmed, and it is matched as written and as JSON escapes it
when it is at least 8 characters long. That holds for every key the run was
given, by `--api-key`, by either environment variable or on a stdin that was read,
used, unused or refused, and for an error raised before the flags were read.

Until the CLI has the key of the run, the value of an argument spelled like
`--api-key` or `--api-key-stdin`, and the argument behind one, count as keys
wherever they stand. An error raised then waits at most one second for the key
that `--api-key-stdin` announces, unless stdin is a terminal. An argument spelled
like that flag counts wherever it stands, unless it assigns a value other than
true. When no line was read, because stdin is a terminal, was empty or held line ends
only, could not be read, did not end within that second or held more than 8 KiB,
any argument may be the key. The error then leaves out
every argument of at least 8 characters that begins with no dash and is no
command, and every such value assigned to a flag, as a whole and behind an `@`,
but not a part of one, such as a property name in `--body`, and not the content
of a file.

Once the CLI has the key, which is before any request, no error reads stdin for
one or takes an argument for one, however it is spelled: a value such as
`--user-agent -api-key=31415926535` hides nothing. A key on a stdin that was not
read, because a flag said so and the key came from elsewhere, is not known then.
Successful response data on stdout is never redacted.

Response data is decoded and written again, not copied byte for byte. JSON
output sorts object keys, keeps the last of a repeated key, and writes `<`,
`>`, `&`, U+2028 and U+2029 inside strings as `\u003c`, `\u003e`, `\u0026`,
`\u2028` and `\u2029`; a string escape that is not a valid surrogate pair is
read as U+FFFD. A number keeps the spelling
the API sent (`1.50`, `1E2`, `-0`), with one exception: an integer outside
−(2^53−1)…2^53−1, which a JSON reader that uses doubles would round, is printed
as a string of its exact digits (`"id": "9007199254740993"`). A CSV cell prints
such an integer as its exact digits, unquoted.

With `--json`, every line on stderr is one JSON object. A warning is an object
with the single key `warning`, printed before any request; the only warning
today is the one for the deprecated `--api-key` flag:
`{"warning":{"category":"deprecated","flag":"--api-key","message":"..."}}`. An
error is an object with the single key `error`, and is the last line:
`{"error":{"message":"..."}}`. It adds `category`, `status`, `requestId`, and
`retryAfterMs` when known, `continuation` for a truncated export, and
`attempted` with `mayHaveCommitted` once a write was started. A bulk update
that leaves an entry incomplete always prints `"category":"partial"` with
`incomplete`, `total`, `attempted` and `mayHaveCommitted`: `incomplete` counts
the rows that are not `completed`, `attempted` is true when at least one
entry's write was sent, and `mayHaveCommitted` is true when at least one row is
`ambiguous`. `total - incomplete` entries completed, and `mayHaveCommitted:
false` says only that no outcome is in doubt. A report that could not be
written is named in `message`, and `mayHaveCommitted` is then true unless every
sent entry was rejected. When the API's error body states them, it also adds `code`
(the numeric `errorCode`), `label` (the `errorLabel`), and `violations` (at
most 100 entries of `{"fieldName":"...","message":"..."}`). A problem-details
body (`detail`, `instance`, `status`, `title`) states none of the three, and a
download-link failure never carries them.

Redaction changes text only. The envelope and the `items-bulk-update` report
are always valid JSON, and a number in them (`code`, `status`, `total`) is
never altered, even when the configured key is all digits and those digits
occur in it. `message` and `detail` quote the response body as text, where the
same digits are replaced: read `code`, `label` and `violations`, not the quoted
body. An `itemId` in the report is the caller's own input. A valid one is
printed as given, as a string of its digits. One that is not an ID is printed
too, so the row can be matched to the file: a number, `true`, `false` or `null`
as written (`null` also when the entry has no `itemId`), a string as text, and
an array or object as its JSON text, the last two with the redaction, escaping
and length bound of other error text.

## See Also

- [Repository README](https://github.com/apet97/plaky115#readme)
- [SECURITY.md](https://github.com/apet97/plaky115/blob/main/SECURITY.md) — API-key handling and the destructive-operation model
- [docs/api-behavior.md](https://github.com/apet97/plaky115/blob/main/docs/api-behavior.md) — verified wire behavior
- [LICENSE](https://github.com/apet97/plaky115/blob/main/LICENSE) — MIT
