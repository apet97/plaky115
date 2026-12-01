// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listSpaces
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newListSpacesCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "list-spaces",
		Short:       "List workspace spaces",
		Long:        "List Plaky spaces visible to the API key, optionally embedding boards. The API rejected pageSize above 1000 on 2026-11-29.",
		Annotations: map[string]string{"plaky115.operations": "listSpaces"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunListSpaces(ctx, cmd, getClient)
		},
	}
	cmd.Flags().StringArray("expand", nil, "Comma-separated list of relationships to be expanded into full objects. Allowed values: board.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page", "Page number.")
	cmd.Flags().Var(plakydx.DecimalInt(), "page-size", "Page size.")
	plakydx.FlagValues(cmd, "expand", "board")
	return cmd
}
