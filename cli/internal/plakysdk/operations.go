// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json
package plakysdk

import (
	"context"
	"fmt"
	"net/url"
	"strings"
)

var Operations = map[string]Operation{
	"listSpaces":              {Method: "GET", Path: "/v1/public/spaces", Effect: "read"},
	"getSpace":                {Method: "GET", Path: "/v1/public/spaces/{spaceId}", Effect: "read"},
	"listBoards":              {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards", Effect: "read"},
	"getBoard":                {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}", Effect: "read"},
	"listItemGroups":          {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups", Effect: "read"},
	"createItemGroup":         {Method: "POST", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups", Effect: "write"},
	"deleteItemGroup":         {Method: "DELETE", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}", Effect: "destructive"},
	"getItemGroup":            {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}", Effect: "read"},
	"updateItemGroup":         {Method: "PUT", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}", Effect: "write"},
	"archiveItemGroup":        {Method: "PUT", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}/archive", Effect: "destructive"},
	"listItems":               {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items", Effect: "read"},
	"createItem":              {Method: "POST", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items", Effect: "write"},
	"deleteItem":              {Method: "DELETE", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}", Effect: "destructive"},
	"getItem":                 {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}", Effect: "read"},
	"listItemComments":        {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments", Effect: "read"},
	"createItemComment":       {Method: "POST", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments", Effect: "write"},
	"deleteItemComment":       {Method: "DELETE", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}", Effect: "destructive"},
	"updateItemComment":       {Method: "PUT", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}", Effect: "write"},
	"replaceCommentReactions": {Method: "PUT", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}/reactions", Effect: "write"},
	"updateItemFields":        {Method: "PATCH", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/fields", Effect: "write"},
	"updateItemField":         {Method: "PATCH", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/fields/{itemFieldKey}", Effect: "write"},
	"listItemFiles":           {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files", Effect: "read"},
	"uploadItemFile":          {Method: "POST", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files", Effect: "write"},
	"deleteItemFile":          {Method: "DELETE", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}", Effect: "destructive"},
	"getItemFile":             {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}", Effect: "read"},
	"updateItemFile":          {Method: "PUT", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}", Effect: "write"},
	"getItemFileDownload":     {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}/download", Effect: "read"},
	"moveItemToGroup":         {Method: "PATCH", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/group", Effect: "write"},
	"listSubitems":            {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/sub-items", Effect: "read"},
	"getSubscriptions":        {Method: "GET", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/subscriptions", Effect: "read"},
	"overrideSubscriptions":   {Method: "PUT", Path: "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/subscriptions", Effect: "destructive"},
	"listTeams":               {Method: "GET", Path: "/v1/public/teams", Effect: "read"},
	"getTeam":                 {Method: "GET", Path: "/v1/public/teams/{teamId}", Effect: "read"},
	"listUsers":               {Method: "GET", Path: "/v1/public/users", Effect: "read"},
	"getCurrentUser":          {Method: "GET", Path: "/v1/public/users/me", Effect: "read"},
}

func (c *Client) ListSpaces(ctx context.Context, opts ListSpacesOptions) (any, error) {
	for _, value := range opts.Expand {
		for _, entry := range strings.Split(value, ",") {
			switch entry {
			case "board":
			default:
				return nil, fmt.Errorf("invalid expand")
			}
		}
	}
	if opts.Page != 0 && opts.Page < 1 {
		return nil, fmt.Errorf("listSpaces: page must be at least 1")
	}
	if opts.Page > 2147483647 {
		return nil, fmt.Errorf("listSpaces: page must be at most 2147483647")
	}
	if opts.PageSize != 0 && opts.PageSize < 1 {
		return nil, fmt.Errorf("listSpaces: pageSize must be at least 1")
	}
	if opts.PageSize > 2147483647 {
		return nil, fmt.Errorf("listSpaces: pageSize must be at most 2147483647")
	}
	path := "/v1/public/spaces"
	query := url.Values{}
	if len(opts.Expand) > 0 {
		query.Set("expand", strings.Join(opts.Expand, ","))
	}
	if opts.Page != 0 {
		query.Set("page", fmt.Sprintf("%d", opts.Page))
	}
	if opts.PageSize != 0 {
		query.Set("pageSize", fmt.Sprintf("%d", opts.PageSize))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listSpaces", "paged-object", out, []string{"data", "hasMore"}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListSpacesOptions struct {
	Expand   []string
	Page     int
	PageSize int
}

func (c *Client) GetSpace(ctx context.Context, opts GetSpaceOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	for _, value := range opts.Expand {
		for _, entry := range strings.Split(value, ",") {
			switch entry {
			case "board":
			default:
				return nil, fmt.Errorf("invalid expand")
			}
		}
	}
	path := strings.ReplaceAll("/v1/public/spaces/{spaceId}", "{spaceId}", url.PathEscape(opts.SpaceId))
	query := url.Values{}
	if len(opts.Expand) > 0 {
		query.Set("expand", strings.Join(opts.Expand, ","))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getSpace", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("getSpace", out, "boards"); err != nil {
		return nil, err
	}
	return out, nil
}

type GetSpaceOptions struct {
	SpaceId string
	Expand  []string
}

func (c *Client) ListBoards(ctx context.Context, opts ListBoardsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if opts.Page != 0 && opts.Page < 1 {
		return nil, fmt.Errorf("listBoards: page must be at least 1")
	}
	if opts.Page > 2147483647 {
		return nil, fmt.Errorf("listBoards: page must be at most 2147483647")
	}
	if opts.PageSize != 0 && opts.PageSize < 1 {
		return nil, fmt.Errorf("listBoards: pageSize must be at least 1")
	}
	if opts.PageSize > 2147483647 {
		return nil, fmt.Errorf("listBoards: pageSize must be at most 2147483647")
	}
	path := strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards", "{spaceId}", url.PathEscape(opts.SpaceId))
	query := url.Values{}
	if opts.Page != 0 {
		query.Set("page", fmt.Sprintf("%d", opts.Page))
	}
	if opts.PageSize != 0 {
		query.Set("pageSize", fmt.Sprintf("%d", opts.PageSize))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listBoards", "paged-object", out, []string{"data", "hasMore"}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListBoardsOptions struct {
	SpaceId  string
	Page     int
	PageSize int
}

func (c *Client) GetBoard(ctx context.Context, opts GetBoardOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getBoard", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("getBoard", out, "fields", "groups"); err != nil {
		return nil, err
	}
	return out, nil
}

type GetBoardOptions struct {
	SpaceId string
	BoardId string
}

func (c *Client) ListItemGroups(ctx context.Context, opts ListItemGroupsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if opts.Page != 0 && opts.Page < 1 {
		return nil, fmt.Errorf("listItemGroups: page must be at least 1")
	}
	if opts.Page > 2147483647 {
		return nil, fmt.Errorf("listItemGroups: page must be at most 2147483647")
	}
	if opts.PageSize != 0 && opts.PageSize < 1 {
		return nil, fmt.Errorf("listItemGroups: pageSize must be at least 1")
	}
	if opts.PageSize > 2147483647 {
		return nil, fmt.Errorf("listItemGroups: pageSize must be at most 2147483647")
	}
	path := strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId))
	query := url.Values{}
	if opts.Page != 0 {
		query.Set("page", fmt.Sprintf("%d", opts.Page))
	}
	if opts.PageSize != 0 {
		query.Set("pageSize", fmt.Sprintf("%d", opts.PageSize))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listItemGroups", "paged-object", out, []string{"data", "hasMore"}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListItemGroupsOptions struct {
	SpaceId  string
	BoardId  string
	Page     int
	PageSize int
}

var CreateItemGroupBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "title", Required: true, Kind: BodyString, MinLength: 1, MaxLength: 255},
	{Name: "color", Required: true, Kind: BodyString},
}}

func (c *Client) CreateItemGroup(ctx context.Context, opts CreateItemGroupOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId))
	req := Request{Method: "POST", Path: path, ExpectedStatuses: []int{201}}
	jsonBody, err := CreateItemGroupBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("createItemGroup", "json-object", out, []string{}, true, false); err != nil {
		return nil, err
	}
	return out, nil
}

type CreateItemGroupOptions struct {
	SpaceId        string
	BoardId        string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) DeleteItemGroup(ctx context.Context, opts DeleteItemGroupOptions) error {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemGroupId); err != nil {
		return err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemGroupId}", url.PathEscape(opts.ItemGroupId))
	req := Request{Method: "DELETE", Path: path, ExpectedStatuses: []int{200}}
	return c.Do(ctx, req, nil)
}

type DeleteItemGroupOptions struct {
	SpaceId     string
	BoardId     string
	ItemGroupId string
}

func (c *Client) GetItemGroup(ctx context.Context, opts GetItemGroupOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemGroupId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemGroupId}", url.PathEscape(opts.ItemGroupId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getItemGroup", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type GetItemGroupOptions struct {
	SpaceId     string
	BoardId     string
	ItemGroupId string
}

var UpdateItemGroupBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "title", Required: true, Kind: BodyString, MinLength: 1, MaxLength: 255},
	{Name: "ranking", Required: true, Kind: BodyString, MinLength: 1},
	{Name: "color", Required: true, Kind: BodyString},
}}

func (c *Client) UpdateItemGroup(ctx context.Context, opts UpdateItemGroupOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemGroupId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemGroupId}", url.PathEscape(opts.ItemGroupId))
	req := Request{Method: "PUT", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := UpdateItemGroupBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("updateItemGroup", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type UpdateItemGroupOptions struct {
	SpaceId        string
	BoardId        string
	ItemGroupId    string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) ArchiveItemGroup(ctx context.Context, opts ArchiveItemGroupOptions) error {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemGroupId); err != nil {
		return err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}/archive", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemGroupId}", url.PathEscape(opts.ItemGroupId))
	req := Request{Method: "PUT", Path: path, ExpectedStatuses: []int{200}}
	return c.Do(ctx, req, nil)
}

type ArchiveItemGroupOptions struct {
	SpaceId     string
	BoardId     string
	ItemGroupId string
}

func (c *Client) ListItems(ctx context.Context, opts ListItemsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	switch opts.SubitemsBehaviour {
	case "INCLUDE", "EXCLUDE", "EMBED", "":
	default:
		return nil, fmt.Errorf("invalid subitemsBehaviour")
	}
	for _, value := range opts.Expand {
		for _, entry := range strings.Split(value, ",") {
			switch entry {
			case "space", "board", "group", "createdBy", "parent", "subscriptions", "fields":
			default:
				return nil, fmt.Errorf("invalid expand")
			}
		}
	}
	if opts.Page != 0 && opts.Page < 1 {
		return nil, fmt.Errorf("listItems: page must be at least 1")
	}
	if opts.Page > 2147483647 {
		return nil, fmt.Errorf("listItems: page must be at most 2147483647")
	}
	if opts.PageSize != 0 && opts.PageSize < 1 {
		return nil, fmt.Errorf("listItems: pageSize must be at least 1")
	}
	if opts.PageSize > 2147483647 {
		return nil, fmt.Errorf("listItems: pageSize must be at most 2147483647")
	}
	path := strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId))
	query := url.Values{}
	if opts.BoardViewId != nil {
		query.Set("boardViewId", fmt.Sprintf("%d", *opts.BoardViewId))
	}
	if opts.ParentId != nil {
		query.Set("parentId", fmt.Sprintf("%d", *opts.ParentId))
	}
	if opts.SubitemsBehaviour != "" {
		query.Set("subitemsBehaviour", opts.SubitemsBehaviour)
	}
	if len(opts.Expand) > 0 {
		query.Set("expand", strings.Join(opts.Expand, ","))
	}
	if opts.Page != 0 {
		query.Set("page", fmt.Sprintf("%d", opts.Page))
	}
	if opts.PageSize != 0 {
		query.Set("pageSize", fmt.Sprintf("%d", opts.PageSize))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listItems", "paged-object", out, []string{"data", "hasMore"}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListItemsOptions struct {
	SpaceId           string
	BoardId           string
	BoardViewId       *int64
	ParentId          *int64
	SubitemsBehaviour string
	Expand            []string
	Page              int
	PageSize          int
}

var CreateItemBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "groupId", Kind: BodyID},
	{Name: "parentId", Kind: BodyID},
	{Name: "subscribedTeamIds", Kind: BodyIDArray},
	{Name: "subscribedUserIds", Kind: BodyIDArray},
}}

func (c *Client) CreateItem(ctx context.Context, opts CreateItemOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId))
	req := Request{Method: "POST", Path: path, ExpectedStatuses: []int{201}}
	jsonBody, err := CreateItemBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("createItem", "json-object", out, []string{}, true, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("createItem", out, "fields"); err != nil {
		return nil, err
	}
	return out, nil
}

type CreateItemOptions struct {
	SpaceId        string
	BoardId        string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) DeleteItem(ctx context.Context, opts DeleteItemOptions) error {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "DELETE", Path: path, ExpectedStatuses: []int{200}}
	return c.Do(ctx, req, nil)
}

type DeleteItemOptions struct {
	SpaceId string
	BoardId string
	ItemId  string
}

func (c *Client) GetItem(ctx context.Context, opts GetItemOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	for _, value := range opts.Expand {
		for _, entry := range strings.Split(value, ",") {
			switch entry {
			case "space", "board", "group", "createdBy", "parent", "subscriptions", "fields":
			default:
				return nil, fmt.Errorf("invalid expand")
			}
		}
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	query := url.Values{}
	if len(opts.Expand) > 0 {
		query.Set("expand", strings.Join(opts.Expand, ","))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getItem", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("getItem", out, "fields"); err != nil {
		return nil, err
	}
	return out, nil
}

type GetItemOptions struct {
	SpaceId string
	BoardId string
	ItemId  string
	Expand  []string
}

func (c *Client) ListItemComments(ctx context.Context, opts ListItemCommentsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listItemComments", "json-array", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListItemCommentsOptions struct {
	SpaceId string
	BoardId string
	ItemId  string
}

var CreateItemCommentBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "text", Required: true, Kind: BodyString, MinLength: 1},
	{Name: "repliesToId", Kind: BodyID},
}}

func (c *Client) CreateItemComment(ctx context.Context, opts CreateItemCommentOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "POST", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := CreateItemCommentBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("createItemComment", "json-object", out, []string{}, true, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("createItemComment", out, "reactions", "replies"); err != nil {
		return nil, err
	}
	return out, nil
}

type CreateItemCommentOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) DeleteItemComment(ctx context.Context, opts DeleteItemCommentOptions) error {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemCommentId); err != nil {
		return err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemCommentId}", url.PathEscape(opts.ItemCommentId))
	req := Request{Method: "DELETE", Path: path, ExpectedStatuses: []int{200}}
	return c.Do(ctx, req, nil)
}

type DeleteItemCommentOptions struct {
	SpaceId       string
	BoardId       string
	ItemId        string
	ItemCommentId string
}

var UpdateItemCommentBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "text", Required: true, Kind: BodyString, MinLength: 1},
	{Name: "repliesToId", Kind: BodyID},
}}

func (c *Client) UpdateItemComment(ctx context.Context, opts UpdateItemCommentOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemCommentId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemCommentId}", url.PathEscape(opts.ItemCommentId))
	req := Request{Method: "PUT", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := UpdateItemCommentBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("updateItemComment", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("updateItemComment", out, "reactions", "replies"); err != nil {
		return nil, err
	}
	return out, nil
}

type UpdateItemCommentOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	ItemCommentId  string
	JSONBody       any
	IdempotencyKey string
}

var ReplaceCommentReactionsBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "reactions", Required: true},
}}

func (c *Client) ReplaceCommentReactions(ctx context.Context, opts ReplaceCommentReactionsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemCommentId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}/reactions", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemCommentId}", url.PathEscape(opts.ItemCommentId))
	req := Request{Method: "PUT", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := ReplaceCommentReactionsBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("replaceCommentReactions", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ReplaceCommentReactionsOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	ItemCommentId  string
	JSONBody       any
	IdempotencyKey string
}

var UpdateItemFieldsBody = BodySchema{Required: true}

func (c *Client) UpdateItemFields(ctx context.Context, opts UpdateItemFieldsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/fields", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "PATCH", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := UpdateItemFieldsBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("updateItemFields", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("updateItemFields", out, "fields"); err != nil {
		return nil, err
	}
	return out, nil
}

type UpdateItemFieldsOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	JSONBody       any
	IdempotencyKey string
}

var UpdateItemFieldBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "value", Required: true},
}}

func (c *Client) UpdateItemField(ctx context.Context, opts UpdateItemFieldOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	switch opts.ItemFieldKey {
	case "", ".", "..":
		return nil, fmt.Errorf("invalid itemFieldKey path segment")
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/fields/{itemFieldKey}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemFieldKey}", url.PathEscape(opts.ItemFieldKey))
	req := Request{Method: "PATCH", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := UpdateItemFieldBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("updateItemField", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("updateItemField", out, "fields"); err != nil {
		return nil, err
	}
	return out, nil
}

type UpdateItemFieldOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	ItemFieldKey   string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) ListItemFiles(ctx context.Context, opts ListItemFilesOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listItemFiles", "json-array", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListItemFilesOptions struct {
	SpaceId string
	BoardId string
	ItemId  string
}

func (c *Client) UploadItemFile(ctx context.Context, opts UploadItemFileOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "POST", Path: path, ExpectedStatuses: []int{201}}
	req.Multipart = opts.Multipart
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("uploadItemFile", "json-object", out, []string{}, true, false); err != nil {
		return nil, err
	}
	return out, nil
}

type UploadItemFileOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	Multipart      *MultipartFileBody
	IdempotencyKey string
}

func (c *Client) DeleteItemFile(ctx context.Context, opts DeleteItemFileOptions) error {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemFileId); err != nil {
		return err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemFileId}", url.PathEscape(opts.ItemFileId))
	req := Request{Method: "DELETE", Path: path, ExpectedStatuses: []int{200}}
	return c.Do(ctx, req, nil)
}

type DeleteItemFileOptions struct {
	SpaceId    string
	BoardId    string
	ItemId     string
	ItemFileId string
}

func (c *Client) GetItemFile(ctx context.Context, opts GetItemFileOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemFileId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemFileId}", url.PathEscape(opts.ItemFileId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getItemFile", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type GetItemFileOptions struct {
	SpaceId    string
	BoardId    string
	ItemId     string
	ItemFileId string
}

var UpdateItemFileBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "name", Required: true, Kind: BodyString, MinLength: 1, MaxLength: 255, FileName: true},
}}

func (c *Client) UpdateItemFile(ctx context.Context, opts UpdateItemFileOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemFileId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemFileId}", url.PathEscape(opts.ItemFileId))
	req := Request{Method: "PUT", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := UpdateItemFileBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("updateItemFile", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type UpdateItemFileOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	ItemFileId     string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) GetItemFileDownload(ctx context.Context, opts GetItemFileDownloadOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemFileId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}/download", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId)), "{itemFileId}", url.PathEscape(opts.ItemFileId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}, SensitiveOutput: true}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getItemFileDownload", "json-object", out, []string{}, false, true); err != nil {
		return nil, err
	}
	return out, nil
}

type GetItemFileDownloadOptions struct {
	SpaceId    string
	BoardId    string
	ItemId     string
	ItemFileId string
}

var MoveItemToGroupBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "itemGroupId", Required: true, Kind: BodyID},
}}

func (c *Client) MoveItemToGroup(ctx context.Context, opts MoveItemToGroupOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/group", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "PATCH", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := MoveItemToGroupBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("moveItemToGroup", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("moveItemToGroup", out, "fields"); err != nil {
		return nil, err
	}
	return out, nil
}

type MoveItemToGroupOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) ListSubitems(ctx context.Context, opts ListSubitemsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	for _, value := range opts.Expand {
		for _, entry := range strings.Split(value, ",") {
			switch entry {
			case "space", "board", "group", "createdBy", "parent", "subscriptions", "fields":
			default:
				return nil, fmt.Errorf("invalid expand")
			}
		}
	}
	if opts.Page != 0 && opts.Page < 1 {
		return nil, fmt.Errorf("listSubitems: page must be at least 1")
	}
	if opts.Page > 2147483647 {
		return nil, fmt.Errorf("listSubitems: page must be at most 2147483647")
	}
	if opts.PageSize != 0 && opts.PageSize < 1 {
		return nil, fmt.Errorf("listSubitems: pageSize must be at least 1")
	}
	if opts.PageSize > 2147483647 {
		return nil, fmt.Errorf("listSubitems: pageSize must be at most 2147483647")
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/sub-items", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	query := url.Values{}
	if len(opts.Expand) > 0 {
		query.Set("expand", strings.Join(opts.Expand, ","))
	}
	if opts.Page != 0 {
		query.Set("page", fmt.Sprintf("%d", opts.Page))
	}
	if opts.PageSize != 0 {
		query.Set("pageSize", fmt.Sprintf("%d", opts.PageSize))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listSubitems", "paged-object", out, []string{"data", "hasMore"}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListSubitemsOptions struct {
	SpaceId  string
	BoardId  string
	ItemId   string
	Expand   []string
	Page     int
	PageSize int
}

func (c *Client) GetSubscriptions(ctx context.Context, opts GetSubscriptionsOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return nil, err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/subscriptions", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getSubscriptions", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("getSubscriptions", out, "teams", "users"); err != nil {
		return nil, err
	}
	return out, nil
}

type GetSubscriptionsOptions struct {
	SpaceId string
	BoardId string
	ItemId  string
}

var OverrideSubscriptionsBody = BodySchema{Required: true, Fields: []BodyField{
	{Name: "userIds", Required: true, Kind: BodyIDArray},
	{Name: "teamIds", Required: true, Kind: BodyIDArray},
}}

func (c *Client) OverrideSubscriptions(ctx context.Context, opts OverrideSubscriptionsOptions) error {
	if _, err := CanonicalInt64ID(opts.SpaceId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.BoardId); err != nil {
		return err
	}
	if _, err := CanonicalInt64ID(opts.ItemId); err != nil {
		return err
	}
	path := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll("/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/subscriptions", "{spaceId}", url.PathEscape(opts.SpaceId)), "{boardId}", url.PathEscape(opts.BoardId)), "{itemId}", url.PathEscape(opts.ItemId))
	req := Request{Method: "PUT", Path: path, ExpectedStatuses: []int{200}}
	jsonBody, err := OverrideSubscriptionsBody.Normalize(opts.JSONBody)
	if err != nil {
		return err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	return c.Do(ctx, req, nil)
}

type OverrideSubscriptionsOptions struct {
	SpaceId        string
	BoardId        string
	ItemId         string
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) ListTeams(ctx context.Context, opts ListTeamsOptions) (any, error) {
	if opts.Page != 0 && opts.Page < 1 {
		return nil, fmt.Errorf("listTeams: page must be at least 1")
	}
	if opts.Page > 2147483647 {
		return nil, fmt.Errorf("listTeams: page must be at most 2147483647")
	}
	if opts.PageSize != 0 && opts.PageSize < 1 {
		return nil, fmt.Errorf("listTeams: pageSize must be at least 1")
	}
	if opts.PageSize > 2147483647 {
		return nil, fmt.Errorf("listTeams: pageSize must be at most 2147483647")
	}
	path := "/v1/public/teams"
	query := url.Values{}
	if opts.Page != 0 {
		query.Set("page", fmt.Sprintf("%d", opts.Page))
	}
	if opts.PageSize != 0 {
		query.Set("pageSize", fmt.Sprintf("%d", opts.PageSize))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listTeams", "paged-object", out, []string{"data", "hasMore"}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListTeamsOptions struct {
	Page     int
	PageSize int
}

func (c *Client) GetTeam(ctx context.Context, opts GetTeamOptions) (any, error) {
	if _, err := CanonicalInt64ID(opts.TeamId); err != nil {
		return nil, err
	}
	path := strings.ReplaceAll("/v1/public/teams/{teamId}", "{teamId}", url.PathEscape(opts.TeamId))
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getTeam", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	if err := ValidateOptionalArrays("getTeam", out, "members"); err != nil {
		return nil, err
	}
	return out, nil
}

type GetTeamOptions struct {
	TeamId string
}

func (c *Client) ListUsers(ctx context.Context, opts ListUsersOptions) (any, error) {
	seenEmails := map[string]bool{}
	for _, value := range opts.Emails {
		if seenEmails[value] {
			return nil, fmt.Errorf("emails must contain unique values")
		}
		seenEmails[value] = true
	}
	switch opts.Status {
	case "ACTIVE", "PENDING", "INACTIVE", "":
	default:
		return nil, fmt.Errorf("invalid status")
	}
	switch opts.Type {
	case "OWNER", "ADMIN", "MEMBER", "VIEWER", "":
	default:
		return nil, fmt.Errorf("invalid type")
	}
	if opts.Page != 0 && opts.Page < 1 {
		return nil, fmt.Errorf("listUsers: page must be at least 1")
	}
	if opts.Page > 2147483647 {
		return nil, fmt.Errorf("listUsers: page must be at most 2147483647")
	}
	if opts.PageSize != 0 && opts.PageSize < 1 {
		return nil, fmt.Errorf("listUsers: pageSize must be at least 1")
	}
	if opts.PageSize > 2147483647 {
		return nil, fmt.Errorf("listUsers: pageSize must be at most 2147483647")
	}
	path := "/v1/public/users"
	query := url.Values{}
	for _, value := range opts.Emails {
		query.Add("emails", value)
	}
	if opts.Status != "" {
		query.Set("status", opts.Status)
	}
	if opts.Type != "" {
		query.Set("type", opts.Type)
	}
	if opts.Page != 0 {
		query.Set("page", fmt.Sprintf("%d", opts.Page))
	}
	if opts.PageSize != 0 {
		query.Set("pageSize", fmt.Sprintf("%d", opts.PageSize))
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("listUsers", "paged-object", out, []string{"data", "hasMore"}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type ListUsersOptions struct {
	Emails   []string
	Status   string
	Type     string
	Page     int
	PageSize int
}

func (c *Client) GetCurrentUser(ctx context.Context, opts GetCurrentUserOptions) (any, error) {
	path := "/v1/public/users/me"
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getCurrentUser", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type GetCurrentUserOptions struct {
}
