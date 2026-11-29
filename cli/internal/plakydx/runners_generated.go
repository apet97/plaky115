// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json
package plakydx

import (
	"context"
	"fmt"
	"strings"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

func RunListSpaces(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	expand, err := optionalStringArrayFlag(cmd, "expand")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("expand") {
		for _, value := range expand {
			for _, entry := range strings.Split(value, ",") {
				switch entry {
				case "board":
				default:
					return fmt.Errorf("invalid expand")
				}
			}
		}
	}
	page, err := optionalIntFlag(cmd, "page", 1, 2147483647)
	if err != nil {
		return err
	}
	pageSize, err := optionalIntFlag(cmd, "page-size", 1, 2147483647)
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListSpacesOptions{
		Expand:   expand,
		Page:     page,
		PageSize: pageSize,
	}
	out, err := c.ListSpaces(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunGetSpace(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	expand, err := optionalStringArrayFlag(cmd, "expand")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("expand") {
		for _, value := range expand {
			for _, entry := range strings.Split(value, ",") {
				switch entry {
				case "board":
				default:
					return fmt.Errorf("invalid expand")
				}
			}
		}
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetSpaceOptions{
		SpaceId: spaceId,
		Expand:  expand,
	}
	out, err := c.GetSpace(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunListBoards(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	page, err := optionalIntFlag(cmd, "page", 1, 2147483647)
	if err != nil {
		return err
	}
	pageSize, err := optionalIntFlag(cmd, "page-size", 1, 2147483647)
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListBoardsOptions{
		SpaceId:  spaceId,
		Page:     page,
		PageSize: pageSize,
	}
	out, err := c.ListBoards(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunGetBoard(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetBoardOptions{
		SpaceId: spaceId,
		BoardId: boardId,
	}
	out, err := c.GetBoard(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunListItemGroups(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	page, err := optionalIntFlag(cmd, "page", 1, 2147483647)
	if err != nil {
		return err
	}
	pageSize, err := optionalIntFlag(cmd, "page-size", 1, 2147483647)
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListItemGroupsOptions{
		SpaceId:  spaceId,
		BoardId:  boardId,
		Page:     page,
		PageSize: pageSize,
	}
	out, err := c.ListItemGroups(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunCreateItemGroup(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.CreateItemGroupBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.CreateItemGroupOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.CreateItemGroup(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunDeleteItemGroup(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	if err := confirmationFlag(cmd); err != nil {
		return err
	}
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemGroupId, err := requiredInt64IDFlag(cmd, "item-group-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.DeleteItemGroupOptions{
		SpaceId:     spaceId,
		BoardId:     boardId,
		ItemGroupId: itemGroupId,
	}
	if err := c.DeleteItemGroup(ctx, opts); err != nil {
		return err
	}
	return emitVoid(cmd)
}

func RunGetItemGroup(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemGroupId, err := requiredInt64IDFlag(cmd, "item-group-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetItemGroupOptions{
		SpaceId:     spaceId,
		BoardId:     boardId,
		ItemGroupId: itemGroupId,
	}
	out, err := c.GetItemGroup(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunUpdateItemGroup(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemGroupId, err := requiredInt64IDFlag(cmd, "item-group-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.UpdateItemGroupBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.UpdateItemGroupOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemGroupId:    itemGroupId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.UpdateItemGroup(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunArchiveItemGroup(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	if err := confirmationFlag(cmd); err != nil {
		return err
	}
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemGroupId, err := requiredInt64IDFlag(cmd, "item-group-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ArchiveItemGroupOptions{
		SpaceId:     spaceId,
		BoardId:     boardId,
		ItemGroupId: itemGroupId,
	}
	if err := c.ArchiveItemGroup(ctx, opts); err != nil {
		return err
	}
	return emitVoid(cmd)
}

func RunListItems(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	boardViewId, err := optionalInt64Flag(cmd, "board-view-id")
	if err != nil {
		return err
	}
	parentId, err := optionalInt64Flag(cmd, "parent-id")
	if err != nil {
		return err
	}
	subitemsBehaviour, err := optionalStringFlag(cmd, "subitems-behaviour")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("subitems-behaviour") {
		switch subitemsBehaviour {
		case "INCLUDE", "EXCLUDE", "EMBED":
		default:
			return fmt.Errorf("invalid subitemsBehaviour")
		}
	}
	expand, err := optionalStringArrayFlag(cmd, "expand")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("expand") {
		for _, value := range expand {
			for _, entry := range strings.Split(value, ",") {
				switch entry {
				case "space", "board", "group", "createdBy", "parent", "subscriptions", "fields":
				default:
					return fmt.Errorf("invalid expand")
				}
			}
		}
	}
	page, err := optionalIntFlag(cmd, "page", 1, 2147483647)
	if err != nil {
		return err
	}
	pageSize, err := optionalIntFlag(cmd, "page-size", 1, 2147483647)
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListItemsOptions{
		SpaceId:           spaceId,
		BoardId:           boardId,
		BoardViewId:       boardViewId,
		ParentId:          parentId,
		SubitemsBehaviour: subitemsBehaviour,
		Expand:            expand,
		Page:              page,
		PageSize:          pageSize,
	}
	out, err := c.ListItems(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunCreateItem(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.CreateItemBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.CreateItemOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.CreateItem(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunDeleteItem(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	if err := confirmationFlag(cmd); err != nil {
		return err
	}
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.DeleteItemOptions{
		SpaceId: spaceId,
		BoardId: boardId,
		ItemId:  itemId,
	}
	if err := c.DeleteItem(ctx, opts); err != nil {
		return err
	}
	return emitVoid(cmd)
}

func RunGetItem(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	expand, err := optionalStringArrayFlag(cmd, "expand")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("expand") {
		for _, value := range expand {
			for _, entry := range strings.Split(value, ",") {
				switch entry {
				case "space", "board", "group", "createdBy", "parent", "subscriptions", "fields":
				default:
					return fmt.Errorf("invalid expand")
				}
			}
		}
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetItemOptions{
		SpaceId: spaceId,
		BoardId: boardId,
		ItemId:  itemId,
		Expand:  expand,
	}
	out, err := c.GetItem(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunListItemComments(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListItemCommentsOptions{
		SpaceId: spaceId,
		BoardId: boardId,
		ItemId:  itemId,
	}
	out, err := c.ListItemComments(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunCreateItemComment(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.CreateItemCommentBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.CreateItemCommentOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.CreateItemComment(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunDeleteItemComment(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	if err := confirmationFlag(cmd); err != nil {
		return err
	}
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemCommentId, err := requiredInt64IDFlag(cmd, "item-comment-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.DeleteItemCommentOptions{
		SpaceId:       spaceId,
		BoardId:       boardId,
		ItemId:        itemId,
		ItemCommentId: itemCommentId,
	}
	if err := c.DeleteItemComment(ctx, opts); err != nil {
		return err
	}
	return emitVoid(cmd)
}

func RunUpdateItemComment(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemCommentId, err := requiredInt64IDFlag(cmd, "item-comment-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.UpdateItemCommentBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.UpdateItemCommentOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		ItemCommentId:  itemCommentId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.UpdateItemComment(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunReplaceCommentReactions(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemCommentId, err := requiredInt64IDFlag(cmd, "item-comment-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.ReplaceCommentReactionsBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ReplaceCommentReactionsOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		ItemCommentId:  itemCommentId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.ReplaceCommentReactions(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunUpdateItemFields(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.UpdateItemFieldsBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.UpdateItemFieldsOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.UpdateItemFields(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunUpdateItemField(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemFieldKey, err := requiredStringFlag(cmd, "item-field-key")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.UpdateItemFieldBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.UpdateItemFieldOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		ItemFieldKey:   itemFieldKey,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.UpdateItemField(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunListItemFiles(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListItemFilesOptions{
		SpaceId: spaceId,
		BoardId: boardId,
		ItemId:  itemId,
	}
	out, err := c.ListItemFiles(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunUploadItemFile(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	upload, err := openUploadFlag(cmd)
	if err != nil {
		return err
	}
	defer upload.Close()
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.UploadItemFileOptions{
		SpaceId: spaceId,
		BoardId: boardId,
		ItemId:  itemId,
		Multipart: &plakysdk.MultipartFileBody{
			Reader:      upload.Reader,
			FileName:    upload.FileName,
			ContentType: upload.ContentType,
		},
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.UploadItemFile(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunDeleteItemFile(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	if err := confirmationFlag(cmd); err != nil {
		return err
	}
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemFileId, err := requiredInt64IDFlag(cmd, "item-file-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.DeleteItemFileOptions{
		SpaceId:    spaceId,
		BoardId:    boardId,
		ItemId:     itemId,
		ItemFileId: itemFileId,
	}
	if err := c.DeleteItemFile(ctx, opts); err != nil {
		return err
	}
	return emitVoid(cmd)
}

func RunGetItemFile(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemFileId, err := requiredInt64IDFlag(cmd, "item-file-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetItemFileOptions{
		SpaceId:    spaceId,
		BoardId:    boardId,
		ItemId:     itemId,
		ItemFileId: itemFileId,
	}
	out, err := c.GetItemFile(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunUpdateItemFile(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemFileId, err := requiredInt64IDFlag(cmd, "item-file-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.UpdateItemFileBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.UpdateItemFileOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		ItemFileId:     itemFileId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.UpdateItemFile(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunGetItemFileDownload(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	itemFileId, err := requiredInt64IDFlag(cmd, "item-file-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetItemFileDownloadOptions{
		SpaceId:    spaceId,
		BoardId:    boardId,
		ItemId:     itemId,
		ItemFileId: itemFileId,
	}
	out, err := c.GetItemFileDownload(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunMoveItemToGroup(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.MoveItemToGroupBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.MoveItemToGroupOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	out, err := c.MoveItemToGroup(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunListSubitems(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	expand, err := optionalStringArrayFlag(cmd, "expand")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("expand") {
		for _, value := range expand {
			for _, entry := range strings.Split(value, ",") {
				switch entry {
				case "space", "board", "group", "createdBy", "parent", "subscriptions", "fields":
				default:
					return fmt.Errorf("invalid expand")
				}
			}
		}
	}
	page, err := optionalIntFlag(cmd, "page", 1, 2147483647)
	if err != nil {
		return err
	}
	pageSize, err := optionalIntFlag(cmd, "page-size", 1, 2147483647)
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListSubitemsOptions{
		SpaceId:  spaceId,
		BoardId:  boardId,
		ItemId:   itemId,
		Expand:   expand,
		Page:     page,
		PageSize: pageSize,
	}
	out, err := c.ListSubitems(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunGetSubscriptions(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetSubscriptionsOptions{
		SpaceId: spaceId,
		BoardId: boardId,
		ItemId:  itemId,
	}
	out, err := c.GetSubscriptions(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunOverrideSubscriptions(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	if err := confirmationFlag(cmd); err != nil {
		return err
	}
	spaceId, err := requiredInt64IDFlag(cmd, "space-id")
	if err != nil {
		return err
	}
	boardId, err := requiredInt64IDFlag(cmd, "board-id")
	if err != nil {
		return err
	}
	itemId, err := requiredInt64IDFlag(cmd, "item-id")
	if err != nil {
		return err
	}
	jsonBody, err := jsonBodyFlag(cmd, plakysdk.OverrideSubscriptionsBody)
	if err != nil {
		return err
	}
	idempotencyKey, err := optionalStringFlag(cmd, "idempotency-key")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.OverrideSubscriptionsOptions{
		SpaceId:        spaceId,
		BoardId:        boardId,
		ItemId:         itemId,
		JSONBody:       jsonBody,
		IdempotencyKey: idempotencyKey,
	}
	if err := c.OverrideSubscriptions(ctx, opts); err != nil {
		return err
	}
	return emitVoid(cmd)
}

func RunListTeams(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	page, err := optionalIntFlag(cmd, "page", 1, 2147483647)
	if err != nil {
		return err
	}
	pageSize, err := optionalIntFlag(cmd, "page-size", 1, 2147483647)
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListTeamsOptions{
		Page:     page,
		PageSize: pageSize,
	}
	out, err := c.ListTeams(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunGetTeam(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	teamId, err := requiredInt64IDFlag(cmd, "team-id")
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetTeamOptions{
		TeamId: teamId,
	}
	out, err := c.GetTeam(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunListUsers(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	emails, err := optionalStringArrayFlag(cmd, "emails")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("emails") {
		seenEmails := map[string]bool{}
		for _, value := range emails {
			if seenEmails[value] {
				return fmt.Errorf("emails must contain unique values")
			}
			seenEmails[value] = true
		}
	}
	status, err := optionalStringFlag(cmd, "status")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("status") {
		switch status {
		case "ACTIVE", "PENDING", "INACTIVE":
		default:
			return fmt.Errorf("invalid status")
		}
	}
	typeValue, err := optionalStringFlag(cmd, "type")
	if err != nil {
		return err
	}
	if cmd.Flags().Changed("type") {
		switch typeValue {
		case "OWNER", "ADMIN", "MEMBER", "VIEWER":
		default:
			return fmt.Errorf("invalid type")
		}
	}
	page, err := optionalIntFlag(cmd, "page", 1, 2147483647)
	if err != nil {
		return err
	}
	pageSize, err := optionalIntFlag(cmd, "page-size", 1, 2147483647)
	if err != nil {
		return err
	}
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.ListUsersOptions{
		Emails:   emails,
		Status:   status,
		Type:     typeValue,
		Page:     page,
		PageSize: pageSize,
	}
	out, err := c.ListUsers(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}

func RunGetCurrentUser(ctx context.Context, cmd *cobra.Command, getClient func(*cobra.Command) (*plakysdk.Client, error)) error {
	c, err := getClient(cmd)
	if err != nil {
		return err
	}
	opts := plakysdk.GetCurrentUserOptions{}
	out, err := c.GetCurrentUser(ctx, opts)
	if err != nil {
		return err
	}
	return EmitJSON(cmd, out)
}
