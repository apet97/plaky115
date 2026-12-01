// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=createItemGroup
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newCreateItemGroupCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "create-item-group",
		Short:       "Create an item group",
		Long:        "Create an item group on one Plaky board. Body: title, color (#RRGGBB), and optionally ranking. color is required because the API answers HTTP 500 without it.",
		Annotations: map[string]string{"plaky115.operations": "createItemGroup", "plaky115.stdin-consumer": "body"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunCreateItemGroup(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("body", "", "Request body JSON, @file.json, or @- for stdin (required)")
	cmd.Flags().String("idempotency-key", "", "Forwarded as the Idempotency-Key header. Printable ASCII only (U+0020 to U+007E). Plaky was observed not to deduplicate on it (2026-11-29). The CLI never retries a write.")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "body")
	return cmd
}
