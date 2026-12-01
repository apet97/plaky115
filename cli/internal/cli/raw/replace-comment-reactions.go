// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=replaceCommentReactions
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newReplaceCommentReactionsCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "replace-comment-reactions",
		Short:       "Replace comment reactions",
		Long:        "Replace the current user's reactions on one Plaky item comment. Body: reactions, an array of {\"value\": \"1f44d\"} with the code point of an emoji. An empty array removes them.",
		Annotations: map[string]string{"plaky115.operations": "replaceCommentReactions", "plaky115.stdin-consumer": "body"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunReplaceCommentReactions(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("space-id", "", "Represents unique space identifier across the system. (required)")
	cmd.Flags().String("board-id", "", "Represents unique board identifier across the system. (required)")
	cmd.Flags().String("item-id", "", "Represents unique item identifier across the system. (required)")
	cmd.Flags().String("item-comment-id", "", "Represents unique item comment identifier across the system. (required)")
	cmd.Flags().String("body", "", "Request body JSON, @file.json, or @- for stdin (required)")
	cmd.Flags().String("idempotency-key", "", "Forwarded as the Idempotency-Key header. Printable ASCII only (U+0020 to U+007E). Plaky was observed not to deduplicate on it (2026-11-29). The CLI never retries a write.")
	plakydx.RequireFlags(cmd, "space-id", "board-id", "item-id", "item-comment-id", "body")
	return cmd
}
