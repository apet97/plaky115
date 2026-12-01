# Recipes

Tasks that take more than one command. The IDs are examples. The CLI recipes
were run against a sandbox board on 2026-12-01, and a test
(`cli/internal/cli/docs_test.go`) holds every command and flag on this page to
the command tree. `jq` 1.7 or later keeps every digit of an ID.

## Check the connection

```bash
plaky115 doctor --check --format json
```

It sends one read. `apiKeyAccepted` is `false` when the API refused the key and
absent when the request failed for another reason.

## Take the key from a secret store

```bash
secret-tool lookup service plaky115 | plaky115 --api-key-stdin workspace-map
```

Any command that prints the key on one line will do. The key is in no argument
and in no environment variable.

## Give an agent the command line

```bash
mkdir -p .claude/skills/plaky115-cli
plaky115 skill > .claude/skills/plaky115-cli/SKILL.md
```

The text belongs to the installed version. A host that reads no skills can start
from `plaky115 commands`, which describes every command as JSON. An MCP host
takes the server instead: [client snippets](install-snippets.md).

## Change one field on many items

```bash
plaky115 fields-list --space-id 123 --board-id 456
plaky115 items-export --space-id 123 --board-id 456 --format jsonl |
  jq -c 'select(any(.fields[]; .key == "status-1" and .value == "1"))
    | {spaceId: (.space | tostring), boardId: (.board | tostring), itemId: (.id | tostring), body: {"status-1": "Done"}}' > updates.jsonl
plaky115 items-bulk-update --file updates.jsonl --dry-run
plaky115 items-bulk-update --file updates.jsonl --requests-per-minute 180 > report.json
```

`fields-list` names the key of each field, its options and a value it accepts.
An export prints the key of a STATUS option, such as `"1"`.

## Send again what was not applied

A report row has the position of its entry in `updates.jsonl`, where lines that
are empty or hold only ASCII white space do not count:

```bash
grep '[^[:space:]]' updates.jsonl > entries.jsonl
jq -r 'to_entries[] | select(.value.status != "completed" and (.value.mayHaveCommitted | not)) | .key + 1' report.json |
  while read -r entry; do sed -n "${entry}p" entries.jsonl; done > again.jsonl
```

A row whose `mayHaveCommitted` is true is left out. Read that item first: the
write may have been applied, and nothing in the API undoes a repeat.

Do not use this on a file with a line that holds only U+0085 or U+00A0. The
command skips such a line, `grep` can count it, and `again.jsonl` then holds the
entry before the one that failed, which may have been applied. The first recipe
writes no such line.

## Act on the exit status

```bash
if plaky115 comments-add --space-id 123 --board-id 456 --item-id 789 --text "Deployed."; then
  echo "commented"
else
  case $? in
    3) echo "the request failed and nothing was written" ;;
    4) echo "the outcome is unknown: read the comments before you try again" ;;
    *) echo "the command or its configuration is wrong" ;;
  esac
fi
```

## Notice changes without webhooks

The public API has no webhooks and an item has no time of its last change.
Compare two exports:

```bash
plaky115 items-export --space-id 123 --board-id 456 --format jsonl |
  jq -cS '{id, title, group, archived, fields}' | sort > now.jsonl
diff last.jsonl now.jsonl
mv now.jsonl last.jsonl
```

## Change a field from an MCP client

[Change a field safely](../examples/mcp/recipes.md) reads the board's fields,
plans the write, runs it and reads the item back.

## Build a value in TypeScript

[`examples/sdk/03-fields-and-create.mjs`](../examples/sdk/03-fields-and-create.mjs)
describes the fields of a board, builds the values and previews the write.
