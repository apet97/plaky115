// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listBoards
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newListBoardsCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "list-boards",
		Short:       "List space boards",
		Long:        "List boards in a Plaky space. The API rejected pageSize above 1000 on 2026-11-29.",
		Annotations: map[string]string{"plaky115.operations": "listBoards"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunListBoards(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().Var(plakydx.DecimalInt(), "page", "Page number.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page-size", "Page size.")
	plakydx.RequireFlags(cmd, "space-id")
	return cmd
}
