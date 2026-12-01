// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listItemGroups
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newListItemGroupsCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "list-item-groups",
		Short:       "List board item groups",
		Long:        "List item groups on one Plaky board. The API rejected pageSize above 1000 on 2026-11-29.",
		Annotations: map[string]string{"plaky115.operations": "listItemGroups"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunListItemGroups(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().Var(plakydx.DecimalInt(), "page", "Page number.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page-size", "Page size.")
	plakydx.RequireFlags(cmd, "space-id", "board-id")
	return cmd
}
