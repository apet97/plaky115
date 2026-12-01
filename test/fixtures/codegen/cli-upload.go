// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=uploadWidgetFile
package raw

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
)

func newUploadWidgetFileCmd(getClient ClientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:         "upload-widget-file",
		Short:       "uploadWidgetFile fixture",
		Long:        "uploadWidgetFile fixture description.",
		Annotations: map[string]string{"plaky115.operations": "uploadWidgetFile", "plaky115.stdin-consumer": "file"},
		Args:        cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			return plakydx.RunUploadWidgetFile(ctx, cmd, getClient)
		},
	}
	cmd.Flags().String("widget-id", "", "Widget identifier. (required)")
	cmd.Flags().String("file", "", "File to upload; use - for stdin (required)")
	cmd.Flags().String("filename", "", "Multipart filename; required with --file - and otherwise defaults to the path basename")
	cmd.Flags().String("content-type", "", "Optional file media type, such as application/pdf")
	cmd.Flags().String("idempotency-key", "", "Forwarded as the Idempotency-Key header. Printable ASCII only (U+0020 to U+007E). Plaky was observed not to deduplicate on it (2026-11-29). The CLI never retries a write.")
	plakydx.RequireFlags(cmd, "widget-id", "file")
	return cmd
}
