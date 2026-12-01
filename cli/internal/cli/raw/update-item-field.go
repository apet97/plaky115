// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=updateItemField
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newUpdateItemFieldCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "update-item-field",
		Short:       "Update one item field",
		Long:        "Replace the stored value of one field on one Plaky item. {\"value\": null} clears it, except that STATUS, LINK and TIMELINE fields reject null (HTTP 400). DEPENDENCY field values are read-only (HTTP 400 ILLEGAL_ATTRIBUTE_VALUE).",
		Annotations: map[string]string{"plaky115.operations": "updateItemField", "plaky115.stdin-consumer": "body"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunUpdateItemField(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("item-id", "", "Represents unique item identifier across the system. (required)")
	cmd.Flags().String("item-field-key", "", "Represents key of the field. (required)")
	cmd.Flags().String("body", "", "Request body JSON, @file.json, or @- for stdin (required)")
	cmd.Flags().String("idempotency-key", "", "Forwarded as the Idempotency-Key header. Printable ASCII only (U+0020 to U+007E). Plaky was observed not to deduplicate on it (2026-11-29). The CLI never retries a write.")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "item-id", "item-field-key", "body")
	return cmd
}
