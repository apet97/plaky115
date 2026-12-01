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
		Long:        "Replace all subscribers of one Plaky item with the users in userIds and the teams in teamIds. Empty arrays remove everyone.",
		Annotations: map[string]string{"plaky115.operations": "overrideSubscriptions", "plaky115.stdin-consumer": "body"},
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
	cmd.Flags().String("idempotency-key", "", "Forwarded as the Idempotency-Key header. Printable ASCII only (U+0020 to U+007E). Plaky was observed not to deduplicate on it (2026-11-29). The CLI never retries a write.")
	cmd.Flags().Bool("confirm", false, "Confirm execution of this destructive raw operation")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "item-id", "body", "confirm")
	return cmd
}
