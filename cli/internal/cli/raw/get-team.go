// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getTeam
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newGetTeamCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "get-team",
		Short: "Retrieve a team",
		Long:  "Retrieve one Plaky team by ID.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunGetTeam(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("team-id", "", "Represents unique team identifier across the system. (required)")
	return cmd
}
