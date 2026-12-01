// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=deleteItemGroup
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newDeleteItemGroupCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "delete-item-group",
		Short:       "Delete an item group",
		Long:        "Delete one Plaky item group and every item in it.",
		Annotations: map[string]string{"plaky115.operations": "deleteItemGroup"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunDeleteItemGroup(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("item-group-id", "", "Represents unique item group identifier across the system. (required)")
	cmd.Flags().Bool("confirm", false, "Confirm execution of this destructive raw operation")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "item-group-id", "confirm")
	return cmd
}
