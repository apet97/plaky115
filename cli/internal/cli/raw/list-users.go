// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listUsers
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newListUsersCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "list-users",
		Short:       "List workspace users",
		Long:        "List Plaky users, optionally filtered by email, status, or role. The API rejected pageSize above 1000 on 2026-11-29.",
		Annotations: map[string]string{"plaky115.operations": "listUsers"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunListUsers(ctx, cmd, getClient)
		},
	}
	cmd.Flags().StringArray("emails", nil, "If provided, you will get list of users filtered for the provided emails")
	cmd.Flags().String("status", "", "If provided, you will get list of users filtered for the provided status Allowed values: ACTIVE, PENDING, INACTIVE.")
	cmd.Flags().String("type", "", "If provided, you will get list of users filtered for the provided type Allowed values: OWNER, ADMIN, MEMBER, VIEWER.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page", "Page number.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page-size", "Page size.")
	plakydx.FlagValues(cmd, "status", "ACTIVE", "PENDING", "INACTIVE")
	plakydx.FlagValues(cmd, "type", "OWNER", "ADMIN", "MEMBER", "VIEWER")
	return cmd
}
