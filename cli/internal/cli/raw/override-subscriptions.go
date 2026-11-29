// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=overrideSubscriptions
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newOverrideSubscriptionsCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "override-subscriptions",
		Short:       "Override item subscriptions",
		Annotations: map[string]string{"plaky115.stdin-consumer": "body"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunOverrideSubscriptions(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("item-id", "", "Represents unique item identifier across the system. (required)")
	cmd.Flags().String("body", "", "Request body JSON, @file.json, or @- for stdin (required)")
	cmd.Flags().String("idempotency-key", "", "Optional Idempotency-Key header. This write is sent once.")
	cmd.Flags().Bool("confirm", false, "Confirm execution of this destructive raw operation")
	return cmd
}
