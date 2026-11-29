// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listTeams
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newListTeamsCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "list-teams",
		Short: "List workspace teams",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunListTeams(ctx, cmd, getClient)
		},
	}
	cmd.Flags().Var(plakydx.DecimalInt(), "page", "Page number.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page-size", "Page size.")
	return cmd
}
