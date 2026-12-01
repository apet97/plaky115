package cli

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

type fieldInput struct {
	nullable bool
	input    string
	example  any
}

var fieldInputs = map[string]fieldInput{
	"STRING":     {true, "Text.", "Text"},
	"RICH_TEXT":  {true, "Text, Markdown or simple HTML, stored as written.", "**Text**"},
	"NUMBER":     {true, "A finite number.", 12.5},
	"DATE_TIME":  {true, "An ISO date-time with Z or an offset.", "2026-12-01T10:00:00Z"},
	"STATUS":     {false, "One option, by key or title.", nil},
	"TAG":        {true, "An array of options, by key or title. An empty array clears the field.", nil},
	"LINK":       {false, "An object with url and displayText.", map[string]any{"url": "https://example.com", "displayText": "Example"}},
	"PERSON":     {true, "An object with users, by id or email, and teams, by id. An empty object clears the field.", map[string]any{"users": []any{map[string]any{"email": "name@example.com"}}}},
	"TIMELINE":   {false, "An object with start and end, two ISO date-times with Z or an offset. The end is not before the start.", map[string]any{"start": "2026-12-01T10:00:00Z", "end": "2026-12-02T10:00:00Z"}},
	"DEPENDENCY": {false, "The API accepts no value for this type.", nil},
}

func describeFieldInput(row, field map[string]any) {
	_, hasKey := field["key"].(string)
	kind, hasType := field["type"].(string)
	if !hasKey || !hasType {
		return
	}
	row["writable"] = kind != "DEPENDENCY"
	if known, ok := fieldInputs[kind]; ok {
		row["nullable"], row["input"] = known.nullable, known.input
		if known.example != nil {
			row["example"] = known.example
		}
	}
	if kind != "STATUS" && kind != "TAG" {
		return
	}
	options := fieldOptions(field["configuration"])
	row["options"] = options
	example := ""
	for index, option := range options {
		if index == 0 {
			example = option["key"]
		}
		if option["title"] != "" {
			example = option["title"]
			break
		}
	}
	switch {
	case len(options) == 0:
	case kind == "TAG":
		row["example"] = []string{example}
	default:
		row["example"] = example
	}
}

func fieldOptions(configuration any) []map[string]string {
	record, _ := configuration.(map[string]any)
	values, _ := record["values"].([]any)
	options := make([]map[string]string, 0, len(values))
	for _, value := range values {
		option, _ := value.(map[string]any)
		key, hasKey := option["key"].(string)
		title, hasTitle := option["title"].(string)
		if hasKey && hasTitle {
			options = append(options, map[string]string{"key": key, "title": title})
		}
	}
	return options
}

func newFieldsListCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "fields-list",
		Short: "List the fields of a board and the values each accepts.",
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
			showConfig, _ := cmd.Flags().GetBool("show-config")
			c, err := getClient(cmd)
			if err != nil {
				return err
			}
			out, err := c.GetBoard(cmd.Context(), plakysdk.GetBoardOptions{SpaceId: spaceID, BoardId: boardID})
			if err != nil {
				return err
			}
			board, err := plakydx.RequireRecord(out, "get board")
			if err != nil {
				return err
			}
			fields, _ := board["fields"].([]any)
			compact := make([]map[string]any, 0, len(fields))
			for _, f := range fields {
				m, err := plakydx.RequireRecord(f, "board field")
				if err != nil {
					return err
				}
				row := map[string]any{}
				for _, k := range []string{"id", "key", "name", "title", "type", "description"} {
					if v, ok := m[k]; ok && v != nil {
						row[k] = v
					}
				}
				if v, ok := row["name"]; ok {
					row["label"] = v
				} else if v, ok := row["title"]; ok {
					row["label"] = v
				}
				describeFieldInput(row, m)
				if showConfig {
					if v, ok := m["configuration"]; ok {
						row["configuration"] = v
					}
				}
				compact = append(compact, row)
			}
			return plakydx.EmitJSON(cmd, compact)
		},
	}
	cmd.Flags().String("space-id", "", "Space ID (required)")
	cmd.Flags().String("board-id", "", "Board ID (required)")
	cmd.Flags().Bool("show-config", false, "Include the full field configuration block (large)")
	markRequired(cmd, "space-id", "board-id")
	return cmd
}
