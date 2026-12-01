#!/usr/bin/env bash
set -euo pipefail

: "${PLAKY115_API_KEY:?Set PLAKY115_API_KEY}"

SERVER_ARGS=()
if [ -n "${PLAKY115_BASE_URL:-}" ]; then
  SERVER_ARGS=(--server-url "$PLAKY115_BASE_URL")
fi

echo "## commands (what one command takes and changes; sends nothing)"
plaky115 commands items-export

echo "## doctor (configuration, and one read that tries the key)"
plaky115 "${SERVER_ARGS[@]}" doctor --check

echo "## workspace-map (spaces with boards)"
plaky115 "${SERVER_ARGS[@]}" workspace-map

if [ -n "${PLAKY115_SPACE_ID:-}" ] && [ -n "${PLAKY115_BOARD_ID:-}" ]; then
  echo "## find items by text"
  plaky115 "${SERVER_ARGS[@]}" find --type item \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" \
    --query "smoke" --limit 200

  echo "## fields-list"
  plaky115 "${SERVER_ARGS[@]}" fields-list \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID"

  echo "## item-groups-list"
  plaky115 "${SERVER_ARGS[@]}" item-groups-list \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID"

  echo "## item-groups-create (dry-run; writes nothing)"
  plaky115 "${SERVER_ARGS[@]}" item-groups-create \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" \
    --title "Recipe group" --color "#3366FF" --dry-run

  echo "## item-groups-archive (dry-run; writes nothing)"
  plaky115 "${SERVER_ARGS[@]}" item-groups-archive \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" \
    --item-group-id 1 --dry-run

  plaky115 "${SERVER_ARGS[@]}" items-create-simple \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" --title "Recipe item" \
    --subscribed-user-id 9007199254740993 --subscribed-team-id 7 --dry-run

  echo "## items-bulk-update from JSON Lines (dry-run; writes nothing)"
  printf '{"spaceId":"%s","boardId":"%s","itemId":"1","body":{"string-1":"Recipe"}}\n' \
    "$PLAKY115_SPACE_ID" "$PLAKY115_BOARD_ID" |
    plaky115 "${SERVER_ARGS[@]}" items-bulk-update --file - --dry-run

  if [ -n "${PLAKY115_ITEM_ID:-}" ]; then
    item=(--space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" --item-id "$PLAKY115_ITEM_ID")
    plaky115 "${SERVER_ARGS[@]}" items-get-subscriptions "${item[@]}"
    plaky115 "${SERVER_ARGS[@]}" items-override-subscriptions "${item[@]}" --clear --dry-run
    if [ -n "${PLAKY115_ITEM_GROUP_ID:-}" ]; then
      plaky115 "${SERVER_ARGS[@]}" items-move-to-group "${item[@]}" --item-group-id "$PLAKY115_ITEM_GROUP_ID" --dry-run
    fi
    echo "## item-files-list"
    plaky115 "${SERVER_ARGS[@]}" item-files-list \
      --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" \
      --item-id "$PLAKY115_ITEM_ID"
  else
    echo "(set PLAKY115_ITEM_ID for subscriber and file reads)"
  fi

  echo "## items-export as CSV"
  plaky115 "${SERVER_ARGS[@]}" items-export \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" \
    --format csv --csv-safety spreadsheet

  echo "## comments-add (dry-run; writes nothing)"
  plaky115 "${SERVER_ARGS[@]}" comments-add \
    --space-id "$PLAKY115_SPACE_ID" --board-id "$PLAKY115_BOARD_ID" \
    --item-id 1 --text "Note" --dry-run
else
  echo "(set PLAKY115_SPACE_ID and PLAKY115_BOARD_ID for board/item recipes)"
fi
