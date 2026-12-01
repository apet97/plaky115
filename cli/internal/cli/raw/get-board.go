// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getBoard
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newGetBoardCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "get-board",
		Short:       "Retrieve a board",
		Long:        "Retrieve one Plaky board by space ID and board ID.",
		Annotations: map[string]string{"plaky115.operations": "getBoard"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunGetBoard(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	plakydx.RequireFlags(cmd, "space-id", "board-id")
	return cmd
}
