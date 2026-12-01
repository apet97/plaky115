// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listItemComments
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newListItemCommentsCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "list-item-comments",
		Short:       "List item comments",
		Long:        "List comments on one Plaky item.",
		Annotations: map[string]string{"plaky115.operations": "listItemComments"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunListItemComments(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("item-id", "", "Represents unique item identifier across the system. (required)")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "item-id")
	return cmd
}
