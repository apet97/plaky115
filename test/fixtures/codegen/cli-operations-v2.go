// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json
package plakysdk

import (
	"context"
	"fmt"
	"net/url"
	"strings"
)

var Operations = map[string]Operation{
	"getWidget":        {Method: "GET", Path: "/v1/widgets/{widgetId}", Effect: "read"},
	"createWidget":     {Method: "POST", Path: "/v1/widgets", Effect: "write"},
	"archiveWidget":    {Method: "PUT", Path: "/v1/widgets/{widgetId}/archive", Effect: "destructive"},
	"uploadWidgetFile": {Method: "POST", Path: "/v1/widgets/{widgetId}/files", Effect: "write"},
	"deleteWidget":     {Method: "DELETE", Path: "/v1/widgets/{widgetId}", Effect: "destructive"},
}

func (c *Client) GetWidget(ctx context.Context, opts GetWidgetOptions) (any, error) {
	switch opts.WidgetId {
	case "", ".", "..":
		return nil, fmt.Errorf("invalid widgetId path segment")
	}
	switch opts.Status {
	case "OPEN", "DONE", "":
	default:
		return nil, fmt.Errorf("invalid status")
	}
	path := strings.ReplaceAll("/v1/widgets/{widgetId}", "{widgetId}", url.PathEscape(opts.WidgetId))
	query := url.Values{}
	if opts.Status != "" {
		query.Set("status", opts.Status)
	}
	if opts.Limit != nil {
		query.Set("limit", fmt.Sprintf("%d", *opts.Limit))
	}
	if opts.Cursor != nil {
		query.Set("cursor", fmt.Sprintf("%d", *opts.Cursor))
	}
	for _, value := range opts.Labels {
		query.Add("labels", value)
	}
	req := Request{Method: "GET", Path: path, ExpectedStatuses: []int{200}}
	req.Query = query
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("getWidget", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type GetWidgetOptions struct {
	WidgetId string
	Status   string
	Limit    *int
	Cursor   *int64
	Labels   []string
}

var CreateWidgetBody = BodySchema{Required: true}

func (c *Client) CreateWidget(ctx context.Context, opts CreateWidgetOptions) (any, error) {
	path := "/v1/widgets"
	req := Request{Method: "POST", Path: path, ExpectedStatuses: []int{201}}
	jsonBody, err := CreateWidgetBody.Normalize(opts.JSONBody)
	if err != nil {
		return nil, err
	}
	req.JSONBody = jsonBody
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("createWidget", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type CreateWidgetOptions struct {
	JSONBody       any
	IdempotencyKey string
}

func (c *Client) ArchiveWidget(ctx context.Context, opts ArchiveWidgetOptions) error {
	switch opts.WidgetId {
	case "", ".", "..":
		return fmt.Errorf("invalid widgetId path segment")
	}
	path := strings.ReplaceAll("/v1/widgets/{widgetId}/archive", "{widgetId}", url.PathEscape(opts.WidgetId))
	req := Request{Method: "PUT", Path: path, ExpectedStatuses: []int{200}}
	return c.Do(ctx, req, nil)
}

type ArchiveWidgetOptions struct {
	WidgetId string
}

func (c *Client) UploadWidgetFile(ctx context.Context, opts UploadWidgetFileOptions) (any, error) {
	switch opts.WidgetId {
	case "", ".", "..":
		return nil, fmt.Errorf("invalid widgetId path segment")
	}
	path := strings.ReplaceAll("/v1/widgets/{widgetId}/files", "{widgetId}", url.PathEscape(opts.WidgetId))
	req := Request{Method: "POST", Path: path, ExpectedStatuses: []int{201}}
	req.Multipart = opts.Multipart
	req.Idempotency = opts.IdempotencyKey
	var out any
	if err := c.Do(ctx, req, &out); err != nil {
		return nil, err
	}
	if err := ValidateResponseShape("uploadWidgetFile", "json-object", out, []string{}, false, false); err != nil {
		return nil, err
	}
	return out, nil
}

type UploadWidgetFileOptions struct {
	WidgetId       string
	Multipart      *MultipartFileBody
	IdempotencyKey string
}

func (c *Client) DeleteWidget(ctx context.Context, opts DeleteWidgetOptions) error {
	switch opts.WidgetId {
	case "", ".", "..":
		return fmt.Errorf("invalid widgetId path segment")
	}
	path := strings.ReplaceAll("/v1/widgets/{widgetId}", "{widgetId}", url.PathEscape(opts.WidgetId))
	req := Request{Method: "DELETE", Path: path, ExpectedStatuses: []int{204}}
	return c.Do(ctx, req, nil)
}

type DeleteWidgetOptions struct {
	WidgetId string
}
