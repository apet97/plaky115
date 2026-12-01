// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=archiveItemGroup
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newArchiveItemGroupCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "archive-item-group",
		Short:       "Archive an item group",
		Long:        "Archive one Plaky item group. There is no public unarchive: an archived group is no longer listed or readable (404) and cannot be updated (403), but can still be deleted.",
		Annotations: map[string]string{"plaky115.operations": "archiveItemGroup"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunArchiveItemGroup(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("item-group-id", "", "Represents unique item group identifier across the system. (required)")
	cmd.Flags().Bool("confirm", false, "Confirm execution of this destructive raw operation")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "item-group-id", "confirm")
	return cmd
}
