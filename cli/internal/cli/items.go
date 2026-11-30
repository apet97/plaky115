package cli

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

func newItemsCreateSimpleCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "items-create-simple",
		Short: "Create an item with a title and optional subscribers.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			spaceID, err := requiredFlagString(cmd, "space-id")
			if err != nil {
				return err
			}
			boardID, err := requiredFlagString(cmd, "board-id")
			if err != nil {
				return err
			}
			title, err := requiredFlagString(cmd, "title")
			if err != nil {
				return err
			}
			if err := validateIDValues(
				struct{ name, value string }{"space-id", spaceID},
				struct{ name, value string }{"board-id", boardID},
			); err != nil {
				return err
			}
			dry, _ := cmd.Flags().GetBool("dry-run")
			fields := map[string]any{"title": title}
			for _, subscriber := range []struct{ flag, field string }{{"subscribed-user-id", "subscribedUserIds"}, {"subscribed-team-id", "subscribedTeamIds"}} {
				if cmd.Flags().Changed(subscriber.flag) {
					ids, err := idArrayFlag(cmd, subscriber.flag)
					if err != nil {
						return err
					}
					fields[subscriber.field] = ids
				}
			}
			body, err := plakysdk.CreateItemBody.Normalize(fields)
			if err != nil {
				return err
			}
			if dry {
				return plakydx.EmitJSON(cmd, map[string]any{
					"dryRun":    true,
					"operation": "createItem",
					"payload":   map[string]any{"spaceId": spaceID, "boardId": boardID, "body": body},
				})
			}
			c, err := getClient(cmd)
			if err != nil {
				return err
			}
			out, err := c.CreateItem(cmd.Context(), plakysdk.CreateItemOptions{
				SpaceId:  spaceID,
				BoardId:  boardID,
				JSONBody: body,
			})
			if err != nil {
				return err
			}
			return plakydx.EmitJSON(cmd, out)
		},
	}
	cmd.Flags().String("space-id", "", "Space ID (required)")
	cmd.Flags().String("board-id", "", "Board ID (required)")
	cmd.Flags().StringArray("subscribed-user-id", nil, "User ID to subscribe (repeatable)")
	cmd.Flags().StringArray("subscribed-team-id", nil, "Team ID to subscribe (repeatable)")
	cmd.Flags().String("title", "", "Item title (required)")
	cmd.Flags().Bool("dry-run", false, "Print the plan without calling the API")
	markRequired(cmd, "space-id", "board-id", "title")
	return cmd
}

func newItemsBulkUpdateCommand(getClient clientFactory, printer func(writeSent bool) errorPrinter) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "items-bulk-update",
		Short: "Update many items in one pass from a JSON file (dry-run aware).",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			file, err := requiredFlagString(cmd, "file")
			if err != nil {
				return err
			}
			dry, _ := cmd.Flags().GetBool("dry-run")
			updates, validationErrors, err := parseBulkUpdates(cmd, file)
			if err != nil {
				return err
			}
			invalid := false
			for _, detail := range validationErrors {
				if detail != "" {
					invalid = true
					break
				}
			}
			var c *plakysdk.Client
			var setupErr error
			ctx := cmd.Context()
			if !invalid && !dry && ctx.Err() == nil && len(updates) > 0 {
				c, setupErr = getClient(cmd)
			}
			printer := printer(false)
			results := make([]map[string]any, len(updates))
			outcome := PartialBatchError{Total: len(updates)}
			for i, u := range updates {
				row := map[string]any{"itemId": u.reportedItemID(printer.redactor), "attempted": false, "mayHaveCommitted": false}
				results[i] = row
				switch {
				case validationErrors[i] != "":
					row["status"], row["detail"] = "failed", printer.redactor.SafeErrorText(validationErrors[i])
				case setupErr != nil:
					row["status"], row["detail"] = "failed", printer.format(setupErr)
				case ctx.Err() != nil:
					row["status"], row["detail"] = "unattempted", ctx.Err().Error()
				case invalid:
					row["status"], row["detail"] = "unattempted", "batch contains invalid entries"
				case dry:
					row["status"] = "dry-run"
					continue
				default:
					// The per-entry observer replaces the run-level one; the
					// report and PartialBatchError carry the outcome instead.
					attempted := false
					client := c.WithWriteDispatchObserver(func() { attempted = true })
					_, err := client.UpdateItemFields(ctx, plakysdk.UpdateItemFieldsOptions{
						SpaceId: u.SpaceID, BoardId: u.BoardID, ItemId: u.ItemID, JSONBody: u.Body,
					})
					row["attempted"] = attempted
					if attempted {
						outcome.Attempted++
					}
					if err == nil {
						row["status"] = "completed"
						continue
					}
					// A failed entry does not stop the batch: the next entry is still sent.
					row["status"], row["detail"] = "failed", printer.format(err)
					switch {
					case attempted && !definiteRejection(err):
						row["status"], row["mayHaveCommitted"] = "ambiguous", true
						outcome.Unconfirmed++
					case attempted:
						outcome.Rejected++
					}
				}
				outcome.Incomplete++
			}
			// Without its report a batch still reports by its exit status and
			// error whether a write was sent and may have been applied.
			outcome.ReportErr = plakydx.EmitJSON(cmd, results)
			if outcome.Incomplete > 0 || outcome.Attempted > 0 && outcome.ReportErr != nil {
				return &outcome
			}
			if outcome.ReportErr != nil {
				return outcome.ReportErr
			}
			return ctx.Err()
		},
	}
	cmd.Flags().String("file", "", "Path to JSON file (required)")
	cmd.Flags().Bool("dry-run", false, "Print per-item plan instead of writing")
	markStdinConsumer(cmd, "file")
	markRequired(cmd, "file")
	return cmd
}

// PartialBatchError reports a bulk update with incomplete entries, counted
// from the report rows. Attempted counts the entries whose write was sent,
// whatever its outcome. Rejected counts the sent entries the API refused
// outright (status "failed" with attempted true) and Unconfirmed those with no
// confirmed outcome (status "ambiguous"). ReportErr is why the report could not
// be written, which leaves the caller without the outcome of every sent entry.
type PartialBatchError struct {
	Incomplete, Total, Attempted, Rejected, Unconfirmed int
	ReportErr                                           error
}

func (e *PartialBatchError) Error() string {
	text := fmt.Sprintf("bulk update: %d of %d entries incomplete", e.Incomplete, e.Total)
	if e.ReportErr != nil {
		text += "; the report could not be written: " + e.ReportErr.Error()
	}
	return text
}

// uncertain reports whether a write may have been applied without the caller
// knowing it: an ambiguous entry, or any entry the API did not reject when the
// report that names its outcome was lost.
func (e *PartialBatchError) uncertain() bool {
	return e.Unconfirmed > 0 || e.ReportErr != nil && e.Attempted > e.Rejected
}

type bulkUpdate struct {
	SpaceID string
	BoardID string
	ItemID  string
	Body    any
	// givenItemID is the entry's itemId as the file states it.
	givenItemID any
}

// reportedItemID is the itemId a report row prints. A valid ID is the caller's
// own digits. An invalid one is printed as given: a number, boolean or null as
// written, a string as text, and an array or object as its JSON text, with the
// redaction, escaping and length bound of other error text. An ID or a number
// is one token, replaced only when all of it is the configured key.
func (u bulkUpdate) reportedItemID(redactor plakysdk.Redactor) any {
	if u.ItemID != "" {
		return redactor.RedactToken(u.ItemID)
	}
	switch given := u.givenItemID.(type) {
	case nil, bool:
		return given
	case json.Number:
		if text := redactor.RedactToken(given.String()); text != given.String() {
			return text
		}
		return given
	case string:
		return redactor.SafeErrorText(given)
	default:
		text, _ := canonicalJSON(given)
		return redactor.SafeErrorText(text)
	}
}

func parseBulkUpdates(cmd *cobra.Command, file string) ([]bulkUpdate, []string, error) {
	raw := "@" + file
	if file == "-" {
		raw = "@-"
	}
	value, err := plakydx.ParseBody(cmd, raw)
	if err != nil {
		return nil, nil, err
	}
	entries, ok := value.([]any)
	if !ok {
		return nil, nil, fmt.Errorf("bulk input must be a JSON array")
	}
	updates := make([]bulkUpdate, len(entries))
	validationErrors := make([]string, len(entries))
	for index, entry := range entries {
		path := fmt.Sprintf("bulk update /%d", index)
		record, ok := entry.(map[string]any)
		if !ok {
			validationErrors[index] = path + ": expected JSON object"
			continue
		}
		var details []string
		for name := range record {
			if !slices.Contains([]string{"spaceId", "boardId", "itemId", "body"}, name) {
				details = append(details, path+"/"+name+": unknown property")
			}
		}
		slices.Sort(details)
		updates[index].SpaceID, details = bulkID(record, "spaceId", path, details)
		updates[index].BoardID, details = bulkID(record, "boardId", path, details)
		updates[index].ItemID, details = bulkID(record, "itemId", path, details)
		updates[index].givenItemID = record["itemId"]
		body, present := record["body"]
		if !present {
			details = append(details, path+"/body: required")
		} else if _, ok := body.(map[string]any); !ok {
			details = append(details, path+"/body: expected JSON object")
		} else if updates[index].Body, err = plakysdk.UpdateItemFieldsBody.Normalize(body); err != nil {
			// The same check raw --body gets, made before any entry is written.
			details = append(details, path+"/body: "+err.Error())
		}
		if len(details) > 0 {
			validationErrors[index] = strings.Join(details, "; ")
		}
	}
	return updates, validationErrors, nil
}

func bulkID(record map[string]any, field, path string, details []string) (string, []string) {
	value, present := record[field]
	if !present {
		return "", append(details, path+"/"+field+": required")
	}
	id, err := mustID(value)
	if err != nil {
		return "", append(details, path+"/"+field+": invalid ID")
	}
	return id, details
}

func newItemsExportCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "items-export",
		Short: "Export all items on a board as JSONL or CSV.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			spaceID, err := requiredFlagString(cmd, "space-id")
			if err != nil {
				return err
			}
			boardID, err := requiredFlagString(cmd, "board-id")
			if err != nil {
				return err
			}
			if err := validateIDValues(
				struct{ name, value string }{"space-id", spaceID},
				struct{ name, value string }{"board-id", boardID},
			); err != nil {
				return err
			}
			format, _ := cmd.Flags().GetString("format")
			csvSafety, _ := cmd.Flags().GetString("csv-safety")
			if format != "jsonl" && format != "csv" {
				return fmt.Errorf("--format must be jsonl or csv")
			}
			if csvSafety != "spreadsheet" && csvSafety != "safe" && csvSafety != "raw" {
				return fmt.Errorf("--csv-safety must be spreadsheet or raw (safe is an alias for spreadsheet)")
			}
			page, _ := cmd.Flags().GetInt("page")
			pageIndex, _ := cmd.Flags().GetInt("page-index")
			pageSize, _ := cmd.Flags().GetInt("page-size")
			maxItems, _ := cmd.Flags().GetInt64("max-items")
			maxBytes, _ := cmd.Flags().GetInt64("max-bytes")
			if page < 1 {
				return fmt.Errorf("--page must be at least 1")
			}
			if pageIndex < 0 {
				return fmt.Errorf("--page-index must be non-negative")
			}
			if pageSize < 1 {
				return fmt.Errorf("--page-size must be at least 1")
			}
			if maxItems < 1 {
				return fmt.Errorf("--max-items must be at least 1")
			}
			if maxBytes < 1 {
				return fmt.Errorf("--max-bytes must be at least 1")
			}
			c, err := getClient(cmd)
			if err != nil {
				return err
			}
			return streamItemsExport(cmd, c, spaceID, boardID, format, csvSafety, page, pageIndex, pageSize, maxItems, maxBytes)
		},
	}
	cmd.Flags().String("space-id", "", "Space ID (required)")
	cmd.Flags().String("board-id", "", "Board ID (required)")
	cmd.Flags().String("format", "jsonl", "Output format: jsonl | csv")
	cmd.Flags().String("csv-safety", "spreadsheet", "CSV string safety: spreadsheet (safe) | raw")
	cmd.Flags().Var(plakydx.DecimalIntDefault(1), "page", "First API page or continuation page")
	cmd.Flags().Var(plakydx.DecimalInt(), "page-index", "Zero-based item index within the first continuation page")
	cmd.Flags().Var(plakydx.DecimalIntDefault(200), "page-size", "API page size")
	cmd.Flags().Var(plakydx.DecimalInt64Default(10_000), "max-items", "Maximum items to emit")
	cmd.Flags().Var(plakydx.DecimalInt64Default(16*1024*1024), "max-bytes", "Maximum UTF-8 output bytes")
	markRequired(cmd, "space-id", "board-id")
	return cmd
}

func streamItemsExport(cmd *cobra.Command, c *plakysdk.Client, spaceID, boardID, format, csvSafety string, page, pageIndex, pageSize int, maxItems, maxBytes int64) error {
	ctx := cmd.Context()
	out := cmd.OutOrStdout()
	var csvState *csvRenderer
	var outputBytes int64
	var emitted int64
	fetchPage := func(number int) ([]any, bool, error) {
		raw, err := c.ListItems(ctx, plakysdk.ListItemsOptions{SpaceId: spaceID, BoardId: boardID, Page: number, PageSize: pageSize})
		if err != nil {
			return nil, false, err
		}
		_, batch, more, err := plakydx.RequirePage(raw, "items export response")
		return batch, more, err
	}

	var board any
	if format == "csv" {
		c = c.WithExactJSONNumbers()
		var err error
		board, err = c.GetBoard(ctx, plakysdk.GetBoardOptions{SpaceId: spaceID, BoardId: boardID})
		if err != nil {
			return err
		}
	}

	for pagesRead := 1; ; pagesRead++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		batch, hasMore, err := fetchPage(page)
		if err != nil {
			return err
		}
		if pageIndex > len(batch) {
			return fmt.Errorf("items export continuation index %d exceeds page %d length", pageIndex, page)
		}

		if format == "csv" && csvState == nil {
			seedPage := batch
			if page != 1 {
				seedPage, _, err = fetchPage(1)
				if err != nil {
					return err
				}
			}
			seed, err := recordsFromBatch(seedPage, "items export CSV schema")
			if err != nil {
				return err
			}
			csvState = newCSVRenderer(seed, board, csvSafety)
			header, err := csvState.record(csvState.header)
			if err != nil {
				return err
			}
			if int64(len(header)) > maxBytes {
				return &exportTruncatedError{Page: page, Index: pageIndex,
					message: fmt.Sprintf("items export truncated: max-bytes=%d next-page=%d next-index=%d", maxBytes, page, pageIndex)}
			}
			if _, err := out.Write(header); err != nil {
				return err
			}
			outputBytes += int64(len(header))
		}

		for index := pageIndex; index < len(batch); index++ {
			if err := ctx.Err(); err != nil {
				return err
			}
			if emitted >= maxItems {
				return exportTruncated(maxItems, maxBytes, page, index)
			}
			record, err := plakydx.RequireRecord(batch[index], "items export item")
			if err != nil {
				return err
			}
			var encoded []byte
			if format == "jsonl" {
				encoded, err = json.Marshal(record)
				if err != nil {
					return err
				}
				encoded = append(encoded, '\n')
			} else {
				encoded, err = csvState.renderRow(record, page, index)
				if err != nil {
					return err
				}
			}
			if outputBytes+int64(len(encoded)) > maxBytes {
				return exportTruncated(maxItems, maxBytes, page, index)
			}
			if _, err := out.Write(encoded); err != nil {
				return err
			}
			outputBytes += int64(len(encoded))
			emitted++
		}

		if !hasMore {
			return nil
		}
		if len(batch) == 0 {
			return fmt.Errorf("items export page %d was empty while hasMore was true", page)
		}
		if emitted >= maxItems {
			return exportTruncated(maxItems, maxBytes, page+1, 0)
		}
		if pagesRead >= maxPaginationPages {
			return fmt.Errorf("pagination aborted after %d pages", maxPaginationPages)
		}
		page++
		pageIndex = 0
	}
}

func recordsFromBatch(batch []any, label string) ([]map[string]any, error) {
	records := make([]map[string]any, 0, len(batch))
	for _, value := range batch {
		record, err := plakydx.RequireRecord(value, label)
		if err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, nil
}

// exportTruncatedError reports an export stopped by --max-items or --max-bytes
// together with the page and index that resume it.
type exportTruncatedError struct {
	Page, Index int
	message     string
}

func (e *exportTruncatedError) Error() string { return e.message }

func exportTruncated(maxItems, maxBytes int64, page, index int) error {
	return &exportTruncatedError{Page: page, Index: index,
		message: fmt.Sprintf("items export truncated: max-items=%d max-bytes=%d next-page=%d next-index=%d", maxItems, maxBytes, page, index)}
}

const maxPaginationPages = 10_000

func idArrayFlag(cmd *cobra.Command, flag string) ([]json.Number, error) {
	values, err := cmd.Flags().GetStringArray(flag)
	if err != nil {
		return nil, err
	}
	ids := make([]json.Number, len(values))
	for i, value := range values {
		id, err := canonicalInt64(value)
		if err != nil {
			return nil, fmt.Errorf("--%s: %w", flag, err)
		}
		ids[i] = json.Number(id)
	}
	return ids, nil
}

func itemLocation(cmd *cobra.Command) (plakysdk.GetSubscriptionsOptions, error) {
	var ids plakysdk.GetSubscriptionsOptions
	for _, field := range []struct {
		name string
		dest *string
	}{{"space-id", &ids.SpaceId}, {"board-id", &ids.BoardId}, {"item-id", &ids.ItemId}} {
		value, err := cmd.Flags().GetString(field.name)
		if err != nil {
			return ids, err
		}
		if _, err := canonicalInt64(value); err != nil {
			return ids, fmt.Errorf("--%s: %w", field.name, err)
		}
		*field.dest = value
	}
	return ids, nil
}

// itemMutationPlan prints a --dry-run plan. The body is one the operation's
// schema has accepted: the client applies that schema before it sends, so a
// plan is never printed for a request execution would refuse.
func itemMutationPlan(cmd *cobra.Command, operation string, ids plakysdk.GetSubscriptionsOptions, body any) error {
	return plakydx.EmitJSON(cmd, map[string]any{"dryRun": true, "operation": operation, "payload": map[string]any{"spaceId": ids.SpaceId, "boardId": ids.BoardId, "itemId": ids.ItemId, "body": body}})
}

func newItemsMoveToGroupCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{Use: "items-move-to-group", Short: "Move an item to a group on its board.", Args: cobra.NoArgs}
	addItemIDFlags(cmd, false)
	group := cmd.Flags().String("item-group-id", "", "Destination item group ID")
	key := cmd.Flags().String("idempotency-key", "", idempotencyKeyHelp)
	dry := cmd.Flags().Bool("dry-run", false, "Print the plan without calling the API")
	markRequired(cmd, "item-group-id")
	cmd.RunE = func(cmd *cobra.Command, _ []string) error {
		ids, err := itemLocation(cmd)
		if err != nil {
			return err
		}
		if _, err := canonicalInt64(*group); err != nil {
			return fmt.Errorf("--item-group-id: %w", err)
		}
		body, err := plakysdk.MoveItemToGroupBody.Normalize(map[string]any{"itemGroupId": json.Number(*group)})
		if err != nil {
			return err
		}
		if *dry {
			return itemMutationPlan(cmd, "moveItemToGroup", ids, body)
		}
		c, err := getClient(cmd)
		if err != nil {
			return err
		}
		result, err := c.MoveItemToGroup(cmd.Context(), plakysdk.MoveItemToGroupOptions{SpaceId: ids.SpaceId, BoardId: ids.BoardId, ItemId: ids.ItemId, JSONBody: body, IdempotencyKey: *key})
		if err != nil {
			return err
		}
		return plakydx.EmitJSON(cmd, result)
	}
	return cmd
}

func newItemsGetSubscriptionsCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{Use: "items-get-subscriptions", Short: "List the users and teams subscribed to an item.", Args: cobra.NoArgs}
	addItemIDFlags(cmd, false)
	cmd.RunE = func(cmd *cobra.Command, _ []string) error {
		ids, err := itemLocation(cmd)
		if err != nil {
			return err
		}
		c, err := getClient(cmd)
		if err != nil {
			return err
		}
		result, err := c.GetSubscriptions(cmd.Context(), ids)
		if err != nil {
			return err
		}
		return plakydx.EmitJSON(cmd, result)
	}
	return cmd
}

func newItemsOverrideSubscriptionsCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{Use: "items-override-subscriptions", Short: "Replace all user and team subscriptions for an item.", Args: cobra.NoArgs}
	addItemIDFlags(cmd, false)
	cmd.Flags().StringArray("user-id", nil, "Subscribed user ID (repeatable)")
	cmd.Flags().StringArray("team-id", nil, "Subscribed team ID (repeatable)")
	clear := cmd.Flags().Bool("clear", false, "Remove all subscribers")
	confirm := cmd.Flags().Bool("confirm", false, "Confirm replacement of all subscriptions")
	dry := cmd.Flags().Bool("dry-run", false, "Print the plan without calling the API")
	key := cmd.Flags().String("idempotency-key", "", idempotencyKeyHelp)
	cmd.RunE = func(cmd *cobra.Command, _ []string) error {
		ids, err := itemLocation(cmd)
		if err != nil {
			return err
		}
		users, err := idArrayFlag(cmd, "user-id")
		if err != nil {
			return err
		}
		teams, err := idArrayFlag(cmd, "team-id")
		if err != nil {
			return err
		}
		if len(users)+len(teams) == 0 && !*clear {
			return fmt.Errorf("use --clear to remove all subscribers")
		}
		if *clear && len(users)+len(teams) != 0 {
			return fmt.Errorf("--clear cannot be combined with subscriber IDs")
		}
		body, err := plakysdk.OverrideSubscriptionsBody.Normalize(map[string]any{"userIds": users, "teamIds": teams})
		if err != nil {
			return err
		}
		if *dry {
			return itemMutationPlan(cmd, "overrideSubscriptions", ids, body)
		}
		if !*confirm {
			return fmt.Errorf("--confirm is required to replace subscriptions")
		}
		c, err := getClient(cmd)
		if err != nil {
			return err
		}
		err = c.OverrideSubscriptions(cmd.Context(), plakysdk.OverrideSubscriptionsOptions{SpaceId: ids.SpaceId, BoardId: ids.BoardId, ItemId: ids.ItemId, JSONBody: body, IdempotencyKey: *key})
		if err != nil {
			return err
		}
		return plakydx.EmitJSON(cmd, map[string]any{"ok": true})
	}
	return cmd
}
