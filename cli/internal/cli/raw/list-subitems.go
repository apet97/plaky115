// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listSubitems
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newListSubitemsCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "list-subitems",
		Short:       "List subitems",
		Long:        "List subitems under one Plaky item. The API rejected pageSize above 1000 on 2026-11-29.",
		Annotations: map[string]string{"plaky115.operations": "listSubitems"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunListSubitems(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("item-id", "", "Represents unique item identifier across the system. (required)")
	cmd.Flags().StringArray("expand", nil, "Comma-separated list of relationships to expand into full objects instead of IDs. Allowed values: space, board, group, createdBy, parent, subscriptions, fields.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page", "Page number.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page-size", "Page size.")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "item-id")
	plakydx.FlagValues(cmd, "expand", "space", "board", "group", "createdBy", "parent", "subscriptions", "fields")
	return cmd
}
