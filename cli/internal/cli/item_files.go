package cli

import (
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

func newItemFilesListCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "item-files-list",
		Short: "List files attached to an item.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			spaceID, err := requiredFlagString(cmd, "space-id")
			if err != nil {
				return err
			}
			boardID, err := requiredFlagString(cmd, "board-id")
			if err != nil {
				return err
			}
			itemID, err := requiredFlagString(cmd, "item-id")
			if err != nil {
				return err
			}
			if err := validateIDValues(
				struct{ name, value string }{"space-id", spaceID},
				struct{ name, value string }{"board-id", boardID},
				struct{ name, value string }{"item-id", itemID},
			); err != nil {
				return err
			}
			c, err := getClient(cmd)
			if err != nil {
				return err
			}
			out, err := c.ListItemFiles(cmd.Context(), plakysdk.ListItemFilesOptions{SpaceId: spaceID, BoardId: boardID, ItemId: itemID})
			if err != nil {
				return err
			}
			return plakydx.EmitJSON(cmd, out)
		},
	}
	addItemIDFlags(cmd, false)
	return cmd
}

func newItemFilesUploadCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "item-files-upload",
		Short: "Upload one file to an item.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			spaceID, err := requiredFlagString(cmd, "space-id")
			if err != nil {
				return err
			}
			boardID, err := requiredFlagString(cmd, "board-id")
			if err != nil {
				return err
			}
			itemID, err := requiredFlagString(cmd, "item-id")
			if err != nil {
				return err
			}
			if err := validateIDValues(
				struct{ name, value string }{"space-id", spaceID},
				struct{ name, value string }{"board-id", boardID},
				struct{ name, value string }{"item-id", itemID},
			); err != nil {
				return err
			}
			idempotencyKey, _ := cmd.Flags().GetString("idempotency-key")
			upload, err := plakydx.OpenUpload(cmd)
			if err != nil {
				return err
			}
			defer upload.Close()
			c, err := getClient(cmd)
			if err != nil {
				return err
			}
			out, err := c.UploadItemFile(cmd.Context(), plakysdk.UploadItemFileOptions{
				SpaceId: spaceID, BoardId: boardID, ItemId: itemID,
				Multipart:      &plakysdk.MultipartFileBody{Reader: upload.Reader, FileName: upload.FileName, ContentType: upload.ContentType},
				IdempotencyKey: idempotencyKey,
			})
			if err != nil {
				return err
			}
			return plakydx.EmitJSON(cmd, out)
		},
	}
	addItemIDFlags(cmd, false)
	cmd.Flags().String("file", "", "File to upload; use - for stdin (required)")
	cmd.Flags().String("filename", "", "Filename; required with --file - and otherwise defaults to the path basename")
	cmd.Flags().String("content-type", "", "Optional file media type")
	cmd.Flags().String("idempotency-key", "", "Optional Idempotency-Key header")
	markStdinConsumer(cmd, "file")
	markRequired(cmd, "file")
	return cmd
}

func newItemFilesDownloadLinkCommand(getClient clientFactory) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "item-files-download-link",
		Short: "Return signed download-link metadata without downloading bytes.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			spaceID, err := requiredFlagString(cmd, "space-id")
			if err != nil {
				return err
			}
			boardID, err := requiredFlagString(cmd, "board-id")
			if err != nil {
				return err
			}
			itemID, err := requiredFlagString(cmd, "item-id")
			if err != nil {
				return err
			}
			itemFileID, err := requiredFlagString(cmd, "item-file-id")
			if err != nil {
				return err
			}
			if err := validateIDValues(
				struct{ name, value string }{"space-id", spaceID},
				struct{ name, value string }{"board-id", boardID},
				struct{ name, value string }{"item-id", itemID},
				struct{ name, value string }{"item-file-id", itemFileID},
			); err != nil {
				return err
			}
			c, err := getClient(cmd)
			if err != nil {
				return err
			}
			out, err := c.GetItemFileDownload(cmd.Context(), plakysdk.GetItemFileDownloadOptions{
				SpaceId: spaceID, BoardId: boardID, ItemId: itemID, ItemFileId: itemFileID,
			})
			if err != nil {
				return err
			}
			return plakydx.EmitJSON(cmd, out)
		},
	}
	addItemIDFlags(cmd, true)
	return cmd
}

func addItemIDFlags(cmd *cobra.Command, includeFileID bool) {
	cmd.Flags().String("space-id", "", "Space ID (required)")
	cmd.Flags().String("board-id", "", "Board ID (required)")
	cmd.Flags().String("item-id", "", "Item ID (required)")
	required := []string{"space-id", "board-id", "item-id"}
	if includeFileID {
		cmd.Flags().String("item-file-id", "", "Item file ID (required)")
		required = append(required, "item-file-id")
	}
	markRequired(cmd, required...)
}
