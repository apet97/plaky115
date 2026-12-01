// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getWidget
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newGetWidgetCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "get-widget",
		Short:       "getWidget fixture",
		Long:        "getWidget fixture description.",
		Annotations: map[string]string{"plaky115.operations": "getWidget"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunGetWidget(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("widget-id", "", "Widget identifier. Required by the API. (required)")
	cmd.Flags().String("status", "", "Status filter. Allowed values: OPEN, DONE.")
	cmd.Flags().Var(plakydx.DecimalInt(), "limit", "Result limit.")
	cmd.Flags().Var(plakydx.DecimalInt64(), "cursor", "Numeric cursor.")
	cmd.Flags().StringArray("labels", nil, "Labels to match.")
	plakydx.RequireFlags(cmd, "widget-id")
	plakydx.FlagValues(cmd, "status", "OPEN", "DONE")
	return cmd
}
