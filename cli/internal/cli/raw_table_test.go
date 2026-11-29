package cli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"unicode"

	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

type rawRecording struct {
	calls       atomic.Int32
	method      string
	escapedPath string
	query       map[string][]string
	body        map[string]any
	rawBody     []byte
	contentType string
	idempotency string
	apiKey      string
	multipart   *rawMultipart
	err         error
}

type rawMultipart struct {
	fieldName   string
	fileName    string
	contentType string
	bytes       []byte
}

func rawRecorder(t *testing.T) (*httptest.Server, *rawRecording) {
	t.Helper()
	rec := &rawRecording{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec.method = r.Method
		rec.escapedPath = r.URL.EscapedPath()
		rec.query = map[string][]string(r.URL.Query())
		rec.contentType = r.Header.Get("Content-Type")
		rec.idempotency = r.Header.Get("Idempotency-Key")
		rec.apiKey = r.Header.Get("X-API-Key")
		if r.Body != nil {
			if raw, err := readAllBody(r); err == nil && len(raw) > 0 {
				rec.rawBody = raw
				mediaType, params, parseErr := mime.ParseMediaType(rec.contentType)
				if parseErr == nil && mediaType == "multipart/form-data" {
					rec.multipart, rec.err = parseMultipart(raw, params["boundary"])
				} else {
					decoder := json.NewDecoder(bytes.NewReader(raw))
					decoder.UseNumber()
					rec.err = decoder.Decode(&rec.body)
				}
			} else if err != nil {
				rec.err = err
			}
		}
		rec.calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost && (strings.HasSuffix(r.URL.Path, "/items") || strings.HasSuffix(r.URL.Path, "/files") || strings.HasSuffix(r.URL.Path, "/item-groups")) {
			w.WriteHeader(http.StatusCreated)
		}
		switch {
		case r.Method == http.MethodDelete || strings.HasSuffix(r.URL.Path, "/archive"):
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodGet && (strings.HasSuffix(r.URL.Path, "/comments") || strings.HasSuffix(r.URL.Path, "/files")):
			_, _ = w.Write([]byte(`[{"id":1}]`))
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/download"):
			_, _ = w.Write([]byte(`{"url":"https://download.example.test/file?signature=one","expiresInSeconds":60}`))
		default:
			_, _ = w.Write([]byte(`{"id":1,"title":"demo","ok":true,"data":[],"hasMore":false}`))
		}
	}))
	return server, rec
}

func parseMultipart(raw []byte, boundary string) (*rawMultipart, error) {
	if boundary == "" {
		return nil, fmt.Errorf("multipart boundary is missing")
	}
	reader := multipart.NewReader(bytes.NewReader(raw), boundary)
	part, err := reader.NextPart()
	if err != nil {
		return nil, err
	}
	contents, err := io.ReadAll(part)
	if err != nil {
		return nil, err
	}
	if extra, err := reader.NextPart(); err != io.EOF || extra != nil {
		return nil, fmt.Errorf("multipart request must contain exactly one part")
	}
	return &rawMultipart{
		fieldName:   part.FormName(),
		fileName:    part.FileName(),
		contentType: part.Header.Get("Content-Type"),
		bytes:       contents,
	}, nil
}

func readAllBody(r *http.Request) ([]byte, error) {
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(r.Body); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

type rawCase struct {
	name        string
	operationID string
	args        []string
	stdin       string

	wantMethod      string
	wantPath        string
	wantQuery       map[string][]string
	wantBody        map[string]any
	wantMultipart   *rawMultipart
	checkJSON       bool
	wantErr         string
	wantNoCall      bool
	wantIdempotency string
}

type rawMetadata struct {
	Operations []rawOperation `json:"operations"`
}

type rawOperation struct {
	OperationID string `json:"operationId"`
	Summary     string `json:"summary"`
	Description string `json:"description"`
	Method      string `json:"method"`
	Request     struct {
		Kind           string `json:"kind"`
		FilenamePolicy *struct {
			MaxUTF8Bytes int `json:"maxUtf8Bytes"`
		} `json:"filenamePolicy"`
	} `json:"request"`
	Success struct {
		Kind string `json:"kind"`
	} `json:"success"`
	Confirmation string `json:"confirmation"`
	Parameters   []struct {
		Name     string `json:"name"`
		In       string `json:"in"`
		Required bool   `json:"required"`
	} `json:"parameters"`
	Query []struct {
		Name string `json:"name"`
	} `json:"query"`
	Pagination *struct {
		Inputs []struct {
			Name string `json:"name"`
		} `json:"inputs"`
	} `json:"pagination"`
}

func rawCommandCases() []rawCase {
	return []rawCase{
		{
			name:        "list-spaces with pagination and expand",
			operationID: "listSpaces",
			args:        []string{"list-spaces", "--page", "1", "--page-size", "2", "--expand", "board"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces",
			wantQuery:   rawQuery("page", "1", "pageSize", "2", "expand", "board"),
			checkJSON:   true,
		},
		{
			name:        "list-teams pagination",
			operationID: "listTeams",
			args:        []string{"list-teams", "--page", "3", "--page-size", "4"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/teams",
			wantQuery:   rawQuery("page", "3", "pageSize", "4"),
		},
		{
			name:        "list-users filters and pagination",
			operationID: "listUsers",
			args:        []string{"list-users", "--emails", "one@example.test", "--emails", "two@example.test", "--status", "ACTIVE", "--type", "MEMBER", "--page", "6", "--page-size", "7"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/users",
			wantQuery: map[string][]string{
				"emails":   {"one@example.test", "two@example.test"},
				"status":   {"ACTIVE"},
				"type":     {"MEMBER"},
				"page":     {"6"},
				"pageSize": {"7"},
			},
		},
		{
			name:        "list-boards path param and pagination",
			operationID: "listBoards",
			args:        []string{"list-boards", "--space-id", "7", "--page", "2", "--page-size", "8"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/7/boards",
			wantQuery:   rawQuery("page", "2", "pageSize", "8"),
		},
		{
			name:        "list-items path params and every query flag",
			operationID: "listItems",
			args:        []string{"list-items", "--space-id", "1", "--board-id", "2", "--board-view-id", "0", "--parent-id", "3", "--subitems-behaviour", "EMBED", "--page", "5", "--page-size", "9", "--expand", "space,board"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/items",
			wantQuery: rawQuery(
				"boardViewId", "0", "parentId", "3", "subitemsBehaviour", "EMBED", "page", "5", "pageSize", "9", "expand", "space,board",
			),
		},
		{
			name:       "list-items omits unspecified int64 filters",
			args:       []string{"list-items", "--space-id", "1", "--board-id", "2"},
			wantMethod: http.MethodGet,
			wantPath:   "/v1/public/spaces/1/boards/2/items",
		},
		{
			name:        "get-space single param plus expand",
			operationID: "getSpace",
			args:        []string{"get-space", "--space-id", "9", "--expand", "board"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/9",
			wantQuery:   rawQuery("expand", "board"),
			checkJSON:   true,
		},
		{
			name:        "get-team single param",
			operationID: "getTeam",
			args:        []string{"get-team", "--team-id", "42"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/teams/42",
		},
		{
			name:        "get-current-user no params",
			operationID: "getCurrentUser",
			args:        []string{"get-current-user"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/users/me",
		},
		{
			name:        "get-board nested params",
			operationID: "getBoard",
			args:        []string{"get-board", "--space-id", "1", "--board-id", "2"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2",
		},
		{
			name:        "get-item nested params plus expand",
			operationID: "getItem",
			args:        []string{"get-item", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--expand", "fields"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3",
			wantQuery:   rawQuery("expand", "fields"),
		},
		{
			name:        "list-subitems deep path and every query flag",
			operationID: "listSubitems",
			args:        []string{"list-subitems", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--page", "2", "--page-size", "4", "--expand", "fields"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/sub-items",
			wantQuery:   rawQuery("page", "2", "pageSize", "4", "expand", "fields"),
		},
		{
			name:        "list-item-comments deep path",
			operationID: "listItemComments",
			args:        []string{"list-item-comments", "--space-id", "1", "--board-id", "2", "--item-id", "3"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/comments",
		},
		{
			name:        "list-item-groups pagination",
			operationID: "listItemGroups",
			args:        []string{"list-item-groups", "--space-id", "1", "--board-id", "2", "--page", "2", "--page-size", "10"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/item-groups",
			wantQuery:   rawQuery("page", "2", "pageSize", "10"),
		},
		{
			name:            "create-item-group JSON with explicit idempotency",
			operationID:     "createItemGroup",
			args:            []string{"create-item-group", "--space-id", "1", "--board-id", "2", "--body", `{"title":"Backlog","color":"#123456"}`, "--idempotency-key", "group-create-1"},
			wantMethod:      http.MethodPost,
			wantPath:        "/v1/public/spaces/1/boards/2/item-groups",
			wantBody:        map[string]any{"title": "Backlog", "color": "#123456"},
			wantIdempotency: "group-create-1",
		},
		{
			name:        "delete-item-group confirmed and bodyless",
			operationID: "deleteItemGroup",
			args:        []string{"delete-item-group", "--space-id", "1", "--board-id", "2", "--item-group-id", "3", "--confirm"},
			wantMethod:  http.MethodDelete,
			wantPath:    "/v1/public/spaces/1/boards/2/item-groups/3",
		},
		{
			name:        "get-item-group",
			operationID: "getItemGroup",
			args:        []string{"get-item-group", "--space-id", "1", "--board-id", "2", "--item-group-id", "3"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/item-groups/3",
		},
		{
			name:        "update-item-group JSON",
			operationID: "updateItemGroup",
			args:        []string{"update-item-group", "--space-id", "1", "--board-id", "2", "--item-group-id", "3", "--body", `{"title":"Doing","ranking":"m","color":"#123456"}`},
			wantMethod:  http.MethodPut,
			wantPath:    "/v1/public/spaces/1/boards/2/item-groups/3",
			wantBody:    map[string]any{"title": "Doing", "ranking": "m", "color": "#123456"},
		},
		{
			name:        "archive-item-group confirmed and bodyless",
			operationID: "archiveItemGroup",
			args:        []string{"archive-item-group", "--space-id", "1", "--board-id", "2", "--item-group-id", "3", "--confirm"},
			wantMethod:  http.MethodPut,
			wantPath:    "/v1/public/spaces/1/boards/2/item-groups/3/archive",
		},
		{
			name:        "list-item-files bare array",
			operationID: "listItemFiles",
			args:        []string{"list-item-files", "--space-id", "1", "--board-id", "2", "--item-id", "3"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/files",
		},
		{
			name:          "upload-item-file multipart stdin",
			operationID:   "uploadItemFile",
			args:          []string{"upload-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--file", "-", "--filename", "fixture.txt", "--content-type", "text/plain"},
			stdin:         "upload-bytes",
			wantMethod:    http.MethodPost,
			wantPath:      "/v1/public/spaces/1/boards/2/items/3/files",
			wantMultipart: &rawMultipart{fieldName: "file", fileName: "fixture.txt", contentType: "text/plain", bytes: []byte("upload-bytes")},
		},
		{
			name:        "delete-item-file confirmed and bodyless",
			operationID: "deleteItemFile",
			args:        []string{"delete-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4", "--confirm"},
			wantMethod:  http.MethodDelete,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/files/4",
		},
		{
			name:        "get-item-file",
			operationID: "getItemFile",
			args:        []string{"get-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/files/4",
		},
		{
			name:        "update-item-file JSON",
			operationID: "updateItemFile",
			args:        []string{"update-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4", "--body", `{"name":"renamed.txt"}`},
			wantMethod:  http.MethodPut,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/files/4",
			wantBody:    map[string]any{"name": "renamed.txt"},
		},
		{
			name:        "get-item-file-download one JSON response",
			operationID: "getItemFileDownload",
			args:        []string{"get-item-file-download", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4"},
			wantMethod:  http.MethodGet,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/files/4/download",
		},

		{
			name: "move item to group", operationID: "moveItemToGroup",
			args:       []string{"move-item-to-group", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--body", `{"itemGroupId":9223372036854775807}`},
			wantMethod: http.MethodPatch, wantPath: "/v1/public/spaces/1/boards/2/items/3/group",
			wantBody: map[string]any{"itemGroupId": json.Number("9223372036854775807")},
		},
		{
			name: "get subscriptions", operationID: "getSubscriptions",
			args:       []string{"get-subscriptions", "--space-id", "1", "--board-id", "2", "--item-id", "3"},
			wantMethod: http.MethodGet, wantPath: "/v1/public/spaces/1/boards/2/items/3/subscriptions",
		},
		{
			name: "override subscriptions", operationID: "overrideSubscriptions",
			args:       []string{"override-subscriptions", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--body", `{"userIds":[],"teamIds":[]}`, "--confirm"},
			wantMethod: http.MethodPut, wantPath: "/v1/public/spaces/1/boards/2/items/3/subscriptions",
			wantBody: map[string]any{"userIds": []any{}, "teamIds": []any{}},
		},
		{
			name:        "create-item inline body",
			operationID: "createItem",
			args:        []string{"create-item", "--space-id", "1", "--board-id", "2", "--body", `{"title":"From raw"}`},
			wantMethod:  http.MethodPost,
			wantPath:    "/v1/public/spaces/1/boards/2/items",
			wantBody:    map[string]any{"title": "From raw"},
		},
		{
			name:        "update-item-field PATCH with field key in path",
			operationID: "updateItemField",
			args:        []string{"update-item-field", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-field-key", "status-1", "--body", `{"value":"Done"}`},
			wantMethod:  http.MethodPatch,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/fields/status-1",
			wantBody:    map[string]any{"value": "Done"},
		},
		{
			name:        "update-item-fields PATCH",
			operationID: "updateItemFields",
			args:        []string{"update-item-fields", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--body", `{"string-1":"hi"}`},
			wantMethod:  http.MethodPatch,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/fields",
			wantBody:    map[string]any{"string-1": "hi"},
		},
		{
			name:        "create-item-comment POST",
			operationID: "createItemComment",
			args:        []string{"create-item-comment", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--body", `{"text":"hello"}`},
			wantMethod:  http.MethodPost,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/comments",
			wantBody:    map[string]any{"text": "hello"},
		},
		{
			name:        "update-item-comment PUT",
			operationID: "updateItemComment",
			args:        []string{"update-item-comment", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-comment-id", "5", "--body", `{"text":"edit"}`},
			wantMethod:  http.MethodPut,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/comments/5",
			wantBody:    map[string]any{"text": "edit"},
		},
		{
			name:        "replace-comment-reactions PUT spec body shape",
			operationID: "replaceCommentReactions",
			args:        []string{"replace-comment-reactions", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-comment-id", "5", "--body", `{"reactions":[{"value":"1f44d"}]}`},
			wantMethod:  http.MethodPut,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/comments/5/reactions",
			wantBody:    map[string]any{"reactions": []any{map[string]any{"value": "1f44d"}}},
		},

		{
			name:        "delete-item with confirm",
			operationID: "deleteItem",
			args:        []string{"delete-item", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--confirm"},
			wantMethod:  http.MethodDelete,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3",
		},
		{
			name:        "delete-item-comment with confirm",
			operationID: "deleteItemComment",
			args:        []string{"delete-item-comment", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-comment-id", "5", "--confirm"},
			wantMethod:  http.MethodDelete,
			wantPath:    "/v1/public/spaces/1/boards/2/items/3/comments/5",
		},

		{
			name:       "get-space preserves maximum signed int64 ID",
			args:       []string{"get-space", "--space-id", "9223372036854775807"},
			wantMethod: http.MethodGet,
			wantPath:   "/v1/public/spaces/9223372036854775807",
		},
		{
			name:       "get-space rejects a noncanonical ID",
			args:       []string{"get-space", "--space-id", "01"},
			wantErr:    "invalid non-negative int64 ID",
			wantNoCall: true,
		},
		{
			name:       "update-item-field escapes its non-ID field key",
			args:       []string{"update-item-field", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-field-key", "status/key", "--body", `{"value":null}`},
			wantMethod: http.MethodPatch,
			wantPath:   "/v1/public/spaces/1/boards/2/items/3/fields/status%2Fkey",
			wantBody:   map[string]any{"value": nil},
		},

		{
			name:       "create-item missing body",
			args:       []string{"create-item", "--space-id", "1", "--board-id", "2"},
			wantErr:    "--body is required",
			wantNoCall: true,
		},
		{
			name:       "update-item-field missing body",
			args:       []string{"update-item-field", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-field-key", "status-1"},
			wantErr:    "--body is required",
			wantNoCall: true,
		},
		{
			name:       "replace-comment-reactions missing body",
			args:       []string{"replace-comment-reactions", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-comment-id", "5"},
			wantErr:    "--body is required",
			wantNoCall: true,
		},
		{
			name:       "delete-item missing confirm",
			args:       []string{"delete-item", "--space-id", "1", "--board-id", "2", "--item-id", "3"},
			wantErr:    "--confirm is required",
			wantNoCall: true,
		},
		{
			name:       "delete-item-comment missing confirm",
			args:       []string{"delete-item-comment", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-comment-id", "5"},
			wantErr:    "--confirm is required",
			wantNoCall: true,
		},
		{
			name:       "create-item missing required path param",
			args:       []string{"create-item", "--board-id", "2", "--body", `{"title":"x"}`},
			wantErr:    "--space-id is required",
			wantNoCall: true,
		},
		{
			name:       "get-space missing required path param",
			args:       []string{"get-space"},
			wantErr:    "--space-id is required",
			wantNoCall: true,
		},
		{
			name:       "create-item rejects invalid JSON body",
			args:       []string{"create-item", "--space-id", "1", "--board-id", "2", "--body", `{not json}`},
			wantErr:    "invalid --body JSON",
			wantNoCall: true,
		},
	}
}

func TestRawCommandsTableDriven(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	cases := rawCommandCases()
	operations := loadRawOperations(t)
	covered := map[string]bool{}
	for _, tc := range cases {
		if tc.operationID == "" {
			continue
		}
		if covered[tc.operationID] {
			t.Fatalf("operation %s has more than one canonical table row", tc.operationID)
		}
		covered[tc.operationID] = true
		operation, ok := operations[tc.operationID]
		if !ok {
			t.Fatalf("table row %s is not present in operation metadata", tc.operationID)
		}
		assertRawCaseCoversMetadata(t, tc, operation)
	}
	if len(covered) != len(operations) {
		var missing []string
		for operationID := range operations {
			if !covered[operationID] {
				missing = append(missing, operationID)
			}
		}
		t.Fatalf("raw table covers %d/%d metadata operations; missing %v", len(covered), len(operations), missing)
	}
	if len(operations) != 35 {
		t.Fatalf("operation metadata contains %d operations, want 35", len(operations))
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, rec := rawRecorder(t)
			defer server.Close()

			args := append([]string{"--api-key", "from-flag", "--server-url", server.URL, "raw"}, tc.args...)
			var input *bytes.Buffer
			if tc.stdin != "" {
				input = bytes.NewBufferString(tc.stdin)
			}
			out, err := executeRootWithInput(t, input, args...)

			if tc.wantErr != "" {
				if err == nil {
					t.Fatalf("expected error, got nil; output:\n%s", out)
				}
				if !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("error = %q, want substring %q", err.Error(), tc.wantErr)
				}
				if tc.wantNoCall && rec.calls.Load() != 0 {
					t.Fatalf("API was reached for a case that must short-circuit")
				}
				return
			}

			if err != nil {
				t.Fatalf("unexpected error: %v\noutput:\n%s", err, out)
			}
			if rec.calls.Load() != 1 {
				t.Fatalf("wire calls = %d, want 1", rec.calls.Load())
			}
			if rec.method != tc.wantMethod {
				t.Fatalf("method = %s, want %s", rec.method, tc.wantMethod)
			}
			if rec.escapedPath != tc.wantPath {
				t.Fatalf("path = %s, want %s", rec.escapedPath, tc.wantPath)
			}
			for key, want := range tc.wantQuery {
				got := rec.query[key]
				if !stringSlicesEqual(got, want) {
					t.Fatalf("query[%q] = %v, want %v", key, got, want)
				}
			}
			allowed := map[string]bool{}
			for key := range tc.wantQuery {
				allowed[key] = true
			}
			for key := range rec.query {
				if !allowed[key] {
					t.Fatalf("unexpected query param %q=%v", key, rec.query[key])
				}
			}
			if tc.wantBody != nil {
				if !jsonEqual(rec.body, tc.wantBody) {
					t.Fatalf("body = %#v, want %#v", rec.body, tc.wantBody)
				}
			}
			if rec.err != nil {
				t.Fatalf("record request: %v", rec.err)
			}
			if tc.wantMultipart != nil && !multipartEqual(rec.multipart, tc.wantMultipart) {
				t.Fatalf("multipart = %#v, want %#v", rec.multipart, tc.wantMultipart)
			}
			if rec.idempotency != tc.wantIdempotency {
				t.Fatalf("Idempotency-Key = %q, want %q", rec.idempotency, tc.wantIdempotency)
			}
			if rec.apiKey != "from-flag" {
				t.Fatalf("X-API-Key was not sent to the API")
			}
			if strings.Contains(out, "from-flag") {
				t.Fatalf("stdout leaked the API key: %s", out)
			}
			if tc.operationID != "" {
				operation := operations[tc.operationID]
				assertRawRequestKind(t, operation, rec)
				assertRawOutput(t, operation, out)
			}
			if tc.checkJSON {
				var decoded map[string]any
				if jerr := json.Unmarshal([]byte(out), &decoded); jerr != nil {
					t.Fatalf("stdout is not valid JSON: %v\n%s", jerr, out)
				}
				if decoded["ok"] != true {
					t.Fatalf("stdout JSON missing echoed response field: %s", out)
				}
				if !strings.Contains(out, "\n  ") {
					t.Fatalf("stdout JSON is not indented:\n%s", out)
				}
			}
		})
	}
}

// A raw JSON body is checked against the operation's generated schema however
// it is supplied, and a rejected body never reaches the API.
func TestRawBodyConstraintsApplyToEveryBodySource(t *testing.T) {
	group := []string{"raw", "create-item-group", "--space-id", "1", "--board-id", "2"}
	move := []string{"raw", "move-item-to-group", "--space-id", "1", "--board-id", "2", "--item-id", "3"}
	field := []string{"raw", "update-item-field", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-field-key", "status-1"}
	subscriptions := []string{"raw", "override-subscriptions", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--confirm"}
	create := []string{"raw", "create-item", "--space-id", "1", "--board-id", "2"}
	rename := []string{"raw", "update-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4"}
	for _, test := range []struct {
		name, body, wantErr string
		args                []string
	}{
		{name: "empty title", args: group, body: `{"title":"","color":"#123456"}`, wantErr: `"title" must have at least 1 character(s)`},
		{name: "long title", args: group, body: `{"title":"` + strings.Repeat("a", 256) + `","color":"#123456"}`, wantErr: `"title" must have at most 255 character(s)`},
		{name: "numeric title", args: group, body: `{"title":5,"color":"#123456"}`, wantErr: `"title" must be a string`},
		{name: "text ID", args: move, body: `{"itemGroupId":"abc"}`, wantErr: `"itemGroupId" must be a non-negative int64 ID`},
		// {} would clear the field, and an omitted array would remove those
		// subscribers, so neither is sent on the caller's behalf.
		{name: "field update without value", args: field, body: `{}`, wantErr: `"value" is required`},
		{name: "field update with another property", args: field, body: `{"other":1}`, wantErr: `"value" is required`},
		{name: "subscriptions without either array", args: subscriptions, body: `{}`, wantErr: `"userIds" is required`},
		{name: "subscriptions without teamIds", args: subscriptions, body: `{"userIds":[]}`, wantErr: `"teamIds" is required`},
		{name: "subscriptions without userIds", args: subscriptions, body: `{"teamIds":[]}`, wantErr: `"userIds" is required`},
		// request.idArrayProperties: the property is an array and every
		// element is an int64 ID. One bad element refuses the whole body.
		{name: "null userIds", args: subscriptions, body: `{"userIds":null,"teamIds":[]}`, wantErr: `"userIds" must be an array of non-negative int64 IDs`},
		{name: "null teamIds", args: subscriptions, body: `{"userIds":[],"teamIds":null}`, wantErr: `"teamIds" must be an array of non-negative int64 IDs`},
		{name: "userIds as a string", args: subscriptions, body: `{"userIds":"5","teamIds":[]}`, wantErr: `"userIds" must be an array of non-negative int64 IDs`},
		{name: "text element", args: subscriptions, body: `{"userIds":["abc"],"teamIds":[]}`, wantErr: `"userIds" must be an array of non-negative int64 IDs`},
		{name: "null element after a valid one", args: subscriptions, body: `{"userIds":[5,null],"teamIds":[]}`, wantErr: `"userIds" must be an array of non-negative int64 IDs`},
		{name: "null subscribedUserIds", args: create, body: `{"title":"x","subscribedUserIds":null}`, wantErr: `"subscribedUserIds" must be an array of non-negative int64 IDs`},
		{name: "fractional subscribedTeamIds element", args: create, body: `{"title":"x","subscribedTeamIds":[1.5]}`, wantErr: `"subscribedTeamIds" must be an array of non-negative int64 IDs`},
		// request.fileNameProperties: the upload file-name rule.
		{name: "dot-segment file name", args: rename, body: `{"name":".."}`, wantErr: `"name" must not be a dot segment`},
		{name: "file name with a slash", args: rename, body: `{"name":"a/b"}`, wantErr: `"name" must be a safe UTF-8 name of at most 255 bytes`},
		{name: "file name with a backslash", args: rename, body: `{"name":"a\\b"}`, wantErr: `"name" must be a safe UTF-8 name of at most 255 bytes`},
		{name: "file name with a control character", args: rename, body: `{"name":"a\u0001b"}`, wantErr: `"name" must not contain control characters`},
		{name: "file name of 256 bytes", args: rename, body: `{"name":"` + strings.Repeat("é", 128) + `"}`, wantErr: `"name" must be a safe UTF-8 name of at most 255 bytes`},
	} {
		file := filepath.Join(t.TempDir(), "body.json")
		if err := os.WriteFile(file, []byte(test.body), 0600); err != nil {
			t.Fatal(err)
		}
		for source, input := range map[string]struct{ flag, stdin string }{
			"inline": {flag: test.body}, "file": {flag: "@" + file}, "stdin": {flag: "@-", stdin: test.body},
		} {
			t.Run(test.name+" "+source, func(t *testing.T) {
				server, rec := rawRecorder(t)
				defer server.Close()
				args := append([]string{"--api-key", "from-flag", "--server-url", server.URL}, test.args...)
				out, err := executeRootWithInput(t, bytes.NewBufferString(input.stdin), append(args, "--body", input.flag)...)
				if err == nil || !strings.Contains(err.Error(), test.wantErr) {
					t.Fatalf("error = %v, output %s", err, out)
				}
				if rec.calls.Load() != 0 {
					t.Fatalf("a rejected body reached the API")
				}
			})
		}
	}

	for _, test := range []struct {
		args       []string
		body, want string
	}{
		// An ID above 2^53 keeps every digit, as a JSON number.
		{move, `{"itemGroupId":9223372036854775807}`, `{"itemGroupId":9223372036854775807}`},
		{move, `{"itemGroupId":"9223372036854775807"}`, `{"itemGroupId":9223372036854775807}`},
		{move, `{"itemGroupId":9007199254740993}`, `{"itemGroupId":9007199254740993}`},
		{move, `{"itemGroupId":1e3}`, `{"itemGroupId":1000}`},
		{move, `{"itemGroupId":-0}`, `{"itemGroupId":0}`},
		// A field value is sent as written whatever its type. null clears it.
		{field, `{"value":null}`, `{"value":null}`},
		{field, `{"value":""}`, `{"value":""}`},
		{field, `{"value":0}`, `{"value":0}`},
		{field, `{"value":false}`, `{"value":false}`},
		{field, `{"value":9007199254740993}`, `{"value":9007199254740993}`},
		// Two empty arrays state the removal of every subscriber.
		{subscriptions, `{"userIds":[],"teamIds":[]}`, `{"teamIds":[],"userIds":[]}`},
		// A digit-string element is sent as a JSON number, exact above 2^53.
		// Duplicates and order are the caller's.
		{subscriptions, `{"userIds":["5",5,"9223372036854775807",7],"teamIds":[9007199254740993]}`, `{"teamIds":[9007199254740993],"userIds":[5,5,9223372036854775807,7]}`},
		{create, `{"title":"x","subscribedUserIds":["7"],"subscribedTeamIds":[]}`, `{"subscribedTeamIds":[],"subscribedUserIds":[7],"title":"x"}`},
		{create, `{"title":"x"}`, `{"title":"x"}`},
		// A file name inside the rule is sent byte for byte.
		{rename, `{"name":"résumé 日本語.txt"}`, `{"name":"résumé 日本語.txt"}`},
		{rename, `{"name":"` + strings.Repeat("é", 127) + `a"}`, `{"name":"` + strings.Repeat("é", 127) + `a"}`},
	} {
		var sent string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			sent = string(raw)
			w.Header().Set("Content-Type", "application/json")
			if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/items") {
				w.WriteHeader(http.StatusCreated)
			}
			_, _ = w.Write([]byte(`{"id":3}`))
		}))
		args := append([]string{"--api-key", "from-flag", "--server-url", server.URL}, test.args...)
		_, err := executeRoot(t, append(args, "--body", test.body)...)
		server.Close()
		if err != nil || sent != test.want {
			t.Fatalf("body %s was sent as %s (%v), want %s", test.body, sent, err, test.want)
		}
	}
}

// The file-name rule has one byte limit, and it is the one the metadata states
// for an upload. A rename has no limit of its own.
func TestFileNameByteLimitIsTheMetadataUploadPolicy(t *testing.T) {
	policies := 0
	for id, operation := range loadRawOperations(t) {
		policy := operation.Request.FilenamePolicy
		if policy == nil {
			continue
		}
		policies++
		if policy.MaxUTF8Bytes != plakysdk.MaxFileNameBytes || plakydx.MaxUploadFilenameBytes != plakysdk.MaxFileNameBytes {
			t.Fatalf("%s states %d bytes, the CLI applies %d (upload %d)", id, policy.MaxUTF8Bytes, plakysdk.MaxFileNameBytes, plakydx.MaxUploadFilenameBytes)
		}
	}
	if policies != 1 {
		t.Fatalf("%d operations state a file-name policy, want the upload alone", policies)
	}
}

// Go's base-prefix and underscore integer spellings are not decimal integers,
// and the raw MCP schema accepts none of them.
func TestRawIntegerFlagsAcceptOnlyCanonicalDecimals(t *testing.T) {
	base := []string{"raw", "list-items", "--space-id", "1", "--board-id", "2"}
	for _, flag := range []string{"--parent-id", "--board-view-id", "--page", "--page-size"} {
		for _, value := range []string{"0x10", "0X10", "0b1", "0o7", "1_0", "010", "+1", " 1", "1 ", "1.0", "1e1", "-0", ""} {
			t.Run(flag+"="+value, func(t *testing.T) {
				server, rec := rawRecorder(t)
				defer server.Close()
				args := append([]string{"--api-key", "from-flag", "--server-url", server.URL}, base...)
				out, err := executeRoot(t, append(args, flag, value)...)
				if err == nil || !strings.Contains(err.Error(), "canonical decimal integer") {
					t.Fatalf("error = %v, output %s", err, out)
				}
				if rec.calls.Load() != 0 {
					t.Fatalf("%s %q reached the API with query %v", flag, value, rec.query)
				}
			})
		}
	}

	for _, test := range []struct {
		flag, value, wantErr string
	}{
		{"--parent-id", "0", ""},
		{"--parent-id", "9223372036854775807", ""},
		{"--parent-id", "9223372036854775808", "canonical decimal integer"},
		{"--parent-id", "-1", "canonical decimal integer"},
		{"--page", "7", ""},
		{"--page", "0", "--page must be at least 1"},
		{"--page", "-1", "--page must be at least 1"},
		{"--page-size", "2147483647", ""},
		{"--page-size", "2147483648", "--page-size must be at most 2147483647"},
	} {
		t.Run(test.flag+"="+test.value, func(t *testing.T) {
			server, rec := rawRecorder(t)
			defer server.Close()
			args := append([]string{"--api-key", "from-flag", "--server-url", server.URL}, base...)
			out, err := executeRoot(t, append(args, test.flag, test.value)...)
			if test.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), test.wantErr) || rec.calls.Load() != 0 {
					t.Fatalf("error = %v, calls %d, output %s", err, rec.calls.Load(), out)
				}
				return
			}
			name := map[string]string{"--parent-id": "parentId", "--page": "page", "--page-size": "pageSize"}[test.flag]
			if err != nil || rec.calls.Load() != 1 || !stringSlicesEqual(rec.query[name], []string{test.value}) {
				t.Fatalf("error = %v, calls %d, query %v", err, rec.calls.Load(), rec.query)
			}
		})
	}

	help, err := executeRoot(t, "raw", "list-items", "--help")
	if err != nil {
		t.Fatal(err)
	}
	// pflag prints both int and int64 flags as "int".
	for _, line := range []string{"--parent-id int ", "--board-view-id int ", "--page int ", "--page-size int "} {
		if !strings.Contains(help, line) || strings.Contains(help, "(default 0)") {
			t.Fatalf("help changed for %q:\n%s", line, help)
		}
	}
}

// collectFlags gathers what a flag set's VisitAll visits. The element type is
// inferred, so the test needs no import of the flag package.
func collectFlags[F any](visitAll func(func(F))) []F {
	var flags []F
	visitAll(func(flag F) { flags = append(flags, flag) })
	return flags
}

// No integer flag anywhere in the command tree, hand-written or generated,
// falls back to Go's base-prefix, underscore, leading-zero or plus-sign
// spellings. The hand-written ones keep their names and defaults.
func TestEveryIntegerFlagAcceptsOnlyCanonicalDecimals(t *testing.T) {
	root, err := NewRootCommand()
	if err != nil {
		t.Fatal(err)
	}
	integerTypes := map[string]bool{"int": true, "int8": true, "int16": true, "int32": true, "int64": true,
		"uint": true, "uint8": true, "uint16": true, "uint32": true, "uint64": true, "count": true}
	defaults := map[string]string{}
	var walk func(cmd *cobra.Command)
	walk = func(cmd *cobra.Command) {
		for _, flag := range append(collectFlags(cmd.Flags().VisitAll), collectFlags(cmd.PersistentFlags().VisitAll)...) {
			if !integerTypes[flag.Value.Type()] {
				continue
			}
			name := cmd.CommandPath() + " --" + flag.Name
			defaults[name] = flag.DefValue
			for _, value := range []string{"0x10", "0X10", "0b1", "0o7", "1_0", "010", "+1", " 1", "1 ", "1.0", "1e1", "-0", ""} {
				if err := flag.Value.Set(value); err == nil || !strings.Contains(err.Error(), "canonical decimal integer") {
					t.Errorf("%s accepts %q (error %v)", name, value, err)
				}
			}
		}
		for _, child := range cmd.Commands() {
			walk(child)
		}
	}
	walk(root)
	for name, want := range map[string]string{
		"plaky115 --max-retries":             "2",
		"plaky115 find --page":               "1",
		"plaky115 find --page-index":         "0",
		"plaky115 find --limit":              "200",
		"plaky115 items-export --page":       "1",
		"plaky115 items-export --page-index": "0",
		"plaky115 items-export --page-size":  "200",
		"plaky115 items-export --max-items":  "10000",
		"plaky115 items-export --max-bytes":  "16777216",
	} {
		if got, found := defaults[name]; !found || got != want {
			t.Errorf("%s default = %q (integer flag: %v), want %q", name, got, found, want)
		}
	}

	// End to end: the command stops before any request, and help still
	// states the type and the default.
	for _, command := range [][]string{
		{"find", "--type", "item", "--query", "x", "--space-id", "1", "--board-id", "2", "--limit"},
		{"find", "--type", "item", "--query", "x", "--space-id", "1", "--board-id", "2", "--page"},
		{"find", "--type", "item", "--query", "x", "--space-id", "1", "--board-id", "2", "--page-index"},
		{"items-export", "--space-id", "1", "--board-id", "2", "--page"},
		{"items-export", "--space-id", "1", "--board-id", "2", "--page-index"},
		{"items-export", "--space-id", "1", "--board-id", "2", "--page-size"},
		{"items-export", "--space-id", "1", "--board-id", "2", "--max-items"},
		{"items-export", "--space-id", "1", "--board-id", "2", "--max-bytes"},
		{"raw", "list-spaces", "--max-retries"},
	} {
		for _, value := range []string{"0x10", "1_0", "010", "+1"} {
			t.Run(strings.Join(command[len(command)-1:], "")+"="+value+" "+command[0], func(t *testing.T) {
				server, rec := rawRecorder(t)
				defer server.Close()
				var stdout, stderr bytes.Buffer
				code := Run(append(append([]string{"--api-key", "from-flag", "--server-url", server.URL}, command...), value), &stdout, &stderr)
				if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(stderr.String(), "canonical decimal integer") {
					t.Fatalf("exit %d, %d request(s), stderr %s", code, rec.calls.Load(), &stderr)
				}
			})
		}
	}
	// The bounds are the ones each command already stated. A negative int64
	// is now refused when the flag is parsed, as for the generated flags.
	export := []string{"items-export", "--space-id", "1", "--board-id", "2"}
	find := []string{"find", "--type", "item", "--query", "x", "--space-id", "1", "--board-id", "2"}
	for _, test := range []struct {
		command     []string
		flag, value string
		want        string
	}{
		{export, "--page", "0", "--page must be at least 1"},
		{export, "--page", "-1", "--page must be at least 1"},
		{export, "--page-index", "-1", "--page-index must be non-negative"},
		{export, "--page-size", "0", "--page-size must be at least 1"},
		{export, "--max-items", "0", "--max-items must be at least 1"},
		{export, "--max-items", "-1", "canonical decimal integer"},
		{export, "--max-bytes", "0", "--max-bytes must be at least 1"},
		{export, "--max-bytes", "9223372036854775808", "canonical decimal integer"},
		{find, "--limit", "0", "--limit must be a positive integer"},
		{find, "--limit", "-5", "--limit must be a positive integer"},
		{find, "--page", "2147483648", "--page must be a positive int32"},
		{find, "--page-index", "-1", "--page-index must be non-negative"},
		{[]string{"raw", "list-spaces"}, "--max-retries", "11", "--max-retries must be between 0 and 10"},
		{[]string{"raw", "list-spaces"}, "--max-retries", "-1", "--max-retries must be between 0 and 10"},
	} {
		t.Run(test.command[0]+" "+test.flag+"="+test.value, func(t *testing.T) {
			server, rec := rawRecorder(t)
			defer server.Close()
			var stdout, stderr bytes.Buffer
			code := Run(append(append([]string{"--api-key", "from-flag", "--server-url", server.URL}, test.command...), test.flag, test.value), &stdout, &stderr)
			if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(stderr.String(), test.want) {
				t.Fatalf("exit %d, %d request(s), stderr %s", code, rec.calls.Load(), &stderr)
			}
		})
	}

	help, err := executeRoot(t, "items-export", "--help")
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range []string{
		"--page int ", "(default 1)", "--page-index int ", "--page-size int ", "(default 200)",
		"--max-items int ", "(default 10000)", "--max-bytes int ", "(default 16777216)", "--max-retries int ", "(default 2)",
	} {
		if !strings.Contains(help, line) || strings.Contains(help, "(default 0)") {
			t.Fatalf("help lacks %q:\n%s", line, help)
		}
	}
}

func rawQuery(values ...string) map[string][]string {
	if len(values)%2 != 0 {
		panic("rawQuery requires key/value pairs")
	}
	out := make(map[string][]string, len(values)/2)
	for i := 0; i < len(values); i += 2 {
		out[values[i]] = []string{values[i+1]}
	}
	return out
}

func loadRawOperations(t *testing.T) map[string]rawOperation {
	t.Helper()
	_, current, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("resolve raw table test path")
	}
	path := filepath.Join(filepath.Dir(current), "..", "..", "..", "openapi", "plaky115-operation-metadata.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read operation metadata: %v", err)
	}
	var metadata rawMetadata
	if err := json.Unmarshal(raw, &metadata); err != nil {
		t.Fatalf("decode operation metadata: %v", err)
	}
	out := make(map[string]rawOperation, len(metadata.Operations))
	for _, operation := range metadata.Operations {
		if _, exists := out[operation.OperationID]; exists {
			t.Fatalf("duplicate operation metadata for %s", operation.OperationID)
		}
		out[operation.OperationID] = operation
	}
	return out
}

func assertRawCaseCoversMetadata(t *testing.T, tc rawCase, operation rawOperation) {
	t.Helper()
	if len(tc.args) == 0 || tc.args[0] != camelFlag(operation.OperationID) {
		t.Fatalf("%s command = %v, want %s", operation.OperationID, tc.args, camelFlag(operation.OperationID))
	}
	if tc.wantMethod != operation.Method {
		t.Fatalf("%s method = %s, metadata = %s", operation.OperationID, tc.wantMethod, operation.Method)
	}
	for _, parameter := range operation.Parameters {
		if parameter.In == "path" && parameter.Required && !hasFlag(tc.args, "--"+camelFlag(parameter.Name)) {
			t.Fatalf("%s canonical row omits required path flag --%s", operation.OperationID, camelFlag(parameter.Name))
		}
	}
	queryNames := map[string]bool{}
	for _, parameter := range operation.Query {
		queryNames[parameter.Name] = true
	}
	if operation.Pagination != nil {
		for _, parameter := range operation.Pagination.Inputs {
			queryNames[parameter.Name] = true
		}
	}
	for name := range queryNames {
		if !hasFlag(tc.args, "--"+camelFlag(name)) {
			t.Fatalf("%s canonical row omits query flag --%s", operation.OperationID, camelFlag(name))
		}
	}
	switch operation.Request.Kind {
	case "json":
		if !hasFlag(tc.args, "--body") {
			t.Fatalf("%s canonical row omits --body", operation.OperationID)
		}
	case "multipart":
		if !hasFlag(tc.args, "--file") || !hasFlag(tc.args, "--filename") || !hasFlag(tc.args, "--content-type") {
			t.Fatalf("%s canonical row must cover file, filename, and content-type flags", operation.OperationID)
		}
	case "none":
	default:
		t.Fatalf("%s has unsupported request kind %q", operation.OperationID, operation.Request.Kind)
	}
	if operation.Confirmation == "destructive" && !hasFlag(tc.args, "--confirm") {
		t.Fatalf("%s canonical row omits --confirm", operation.OperationID)
	}
}

func assertRawRequestKind(t *testing.T, operation rawOperation, rec *rawRecording) {
	t.Helper()
	switch operation.Request.Kind {
	case "none":
		if len(rec.rawBody) != 0 || rec.contentType != "" {
			t.Fatalf("%s sent body/content-type: %d bytes, %q", operation.OperationID, len(rec.rawBody), rec.contentType)
		}
	case "json":
		if rec.body == nil || rec.contentType != "application/json" {
			t.Fatalf("%s JSON request = %#v with content-type %q", operation.OperationID, rec.body, rec.contentType)
		}
	case "multipart":
		if rec.multipart == nil || !strings.HasPrefix(rec.contentType, "multipart/form-data; boundary=") {
			t.Fatalf("%s multipart request = %#v with content-type %q", operation.OperationID, rec.multipart, rec.contentType)
		}
	}
}

func assertRawOutput(t *testing.T, operation rawOperation, out string) {
	t.Helper()
	switch operation.Success.Kind {
	case "void":
		if out != "ok\n" {
			t.Fatalf("%s void output = %q", operation.OperationID, out)
		}
	case "json-array":
		var value []any
		if err := json.Unmarshal([]byte(out), &value); err != nil {
			t.Fatalf("%s output is not a top-level JSON array: %v\n%s", operation.OperationID, err, out)
		}
	case "json-object":
		var value map[string]any
		if err := json.Unmarshal([]byte(out), &value); err != nil {
			t.Fatalf("%s output is not one JSON object: %v\n%s", operation.OperationID, err, out)
		}
	case "paged-object":
		var value struct {
			Data    []any `json:"data"`
			HasMore bool  `json:"hasMore"`
		}
		if err := json.Unmarshal([]byte(out), &value); err != nil {
			t.Fatalf("%s output is not one paged JSON object: %v\n%s", operation.OperationID, err, out)
		}
	default:
		t.Fatalf("%s has unsupported success kind %q", operation.OperationID, operation.Success.Kind)
	}
}

func camelFlag(value string) string {
	var out strings.Builder
	for i, r := range value {
		if unicode.IsUpper(r) && i > 0 {
			out.WriteByte('-')
		}
		out.WriteRune(unicode.ToLower(r))
	}
	return out.String()
}

func hasFlag(args []string, name string) bool {
	for _, arg := range args {
		if arg == name || strings.HasPrefix(arg, name+"=") {
			return true
		}
	}
	return false
}

func stringSlicesEqual(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i] != right[i] {
			return false
		}
	}
	return true
}

func multipartEqual(left, right *rawMultipart) bool {
	if left == nil || right == nil {
		return left == right
	}
	return left.fieldName == right.fieldName && left.fileName == right.fileName && left.contentType == right.contentType && bytes.Equal(left.bytes, right.bytes)
}

func TestRawJSONCommandsRejectMissingAndInvalidBody(t *testing.T) {
	operations := loadRawOperations(t)
	for _, tc := range rawCommandCases() {
		operation, ok := operations[tc.operationID]
		if !ok || operation.Request.Kind != "json" {
			continue
		}
		base := withoutFlag(tc.args, "--body")
		for _, probe := range []struct {
			name    string
			args    []string
			wantErr string
		}{
			{name: "missing", args: base, wantErr: "--body is required"},
			{name: "invalid", args: append(append([]string{}, base...), "--body", "{not-json}"), wantErr: "invalid --body JSON"},
		} {
			t.Run(tc.operationID+"/"+probe.name, func(t *testing.T) {
				server, rec := rawRecorder(t)
				defer server.Close()
				args := append([]string{"--api-key", "from-flag", "--server-url", server.URL, "raw"}, probe.args...)
				out, err := executeRoot(t, args...)
				if err == nil || !strings.Contains(err.Error(), probe.wantErr) {
					t.Fatalf("error = %v, want %q; output %s", err, probe.wantErr, out)
				}
				if rec.calls.Load() != 0 {
					t.Fatal("invalid JSON command reached the API")
				}
				if strings.Contains(out+err.Error(), "from-flag") {
					t.Fatal("error output leaked the API key")
				}
			})
		}
	}
}

func TestRawUploadItemFileValidationAndMultipart(t *testing.T) {
	base := []string{"upload-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3"}
	probes := []struct {
		name    string
		args    []string
		stdin   string
		wantErr string
		curated bool
	}{
		{name: "missing file", args: base, wantErr: "--file is required"},
		{name: "stdin missing filename", args: append(append([]string{}, base...), "--file", "-"), stdin: "bytes", wantErr: "--filename is required"},
		{name: "unreadable file", args: append(append([]string{}, base...), "--file", filepath.Join(t.TempDir(), "missing.bin")), wantErr: "open --file"},
		{name: "stdin filename is the current directory", args: append(append([]string{}, base...), "--file", "-", "--filename", "."), stdin: "bytes", wantErr: "upload filename must not be a dot segment"},
		{name: "stdin filename is the parent directory", args: append(append([]string{}, base...), "--file", "-", "--filename", ".."), stdin: "bytes", wantErr: "upload filename must not be a dot segment"},
		{name: "path filename override is the parent directory", args: append(append([]string{}, base...), "--file", filepath.Join(t.TempDir(), "missing.bin"), "--filename", ".."), wantErr: "upload filename must not be a dot segment"},
		{name: "curated upload filename is the parent directory", curated: true, args: []string{"item-files-upload", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--file", "-", "--filename", ".."}, stdin: "bytes", wantErr: "upload filename must not be a dot segment"},
	}
	for _, probe := range probes {
		t.Run(probe.name, func(t *testing.T) {
			server, rec := rawRecorder(t)
			defer server.Close()
			args := []string{"--api-key", "from-flag", "--server-url", server.URL}
			if !probe.curated {
				args = append(args, "raw")
			}
			args = append(args, probe.args...)
			out, err := executeRootWithInput(t, bytes.NewBufferString(probe.stdin), args...)
			if err == nil || !strings.Contains(err.Error(), probe.wantErr) {
				t.Fatalf("error = %v, want %q; output %s", err, probe.wantErr, out)
			}
			if rec.calls.Load() != 0 {
				t.Fatal("invalid upload reached the API")
			}
		})
	}

	t.Run("file bytes and optional content type", func(t *testing.T) {
		server, rec := rawRecorder(t)
		defer server.Close()
		path := filepath.Join(t.TempDir(), "source.bin")
		if err := os.WriteFile(path, []byte{0, 1, 2, 255}, 0o600); err != nil {
			t.Fatal(err)
		}
		out, err := executeRoot(t,
			"--api-key", "from-flag", "--server-url", server.URL, "raw",
			"upload-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3",
			"--file", path, "--filename", "renamed.bin", "--content-type", "application/x-fixture",
		)
		if err != nil {
			t.Fatalf("upload failed: %v\n%s", err, out)
		}
		want := &rawMultipart{fieldName: "file", fileName: "renamed.bin", contentType: "application/x-fixture", bytes: []byte{0, 1, 2, 255}}
		if !multipartEqual(rec.multipart, want) {
			t.Fatalf("multipart = %#v, want %#v", rec.multipart, want)
		}
	})
}

func TestRawDestructiveCommandsRequireConfirmation(t *testing.T) {
	operations := loadRawOperations(t)
	for _, tc := range rawCommandCases() {
		operation, ok := operations[tc.operationID]
		if !ok || operation.Confirmation != "destructive" {
			continue
		}
		t.Run(tc.operationID, func(t *testing.T) {
			server, rec := rawRecorder(t)
			defer server.Close()
			base := []string{"--api-key", "from-flag", "--server-url", server.URL, "raw"}
			out, err := executeRoot(t, append(base, withoutFlag(tc.args, "--confirm")...)...)
			if err == nil || !strings.Contains(err.Error(), "--confirm is required") {
				t.Fatalf("missing confirmation error = %v; output %s", err, out)
			}
			if rec.calls.Load() != 0 {
				t.Fatal("unconfirmed destructive command reached the API")
			}

			out, err = executeRoot(t, append(base, tc.args...)...)
			if err != nil {
				t.Fatalf("confirmed command failed: %v\n%s", err, out)
			}
			assertRawRequestKind(t, operation, rec)
			assertRawOutput(t, operation, out)
		})
	}
}

func TestRawListItemFilesPreservesBareArray(t *testing.T) {
	server, _ := rawRecorder(t)
	defer server.Close()
	out, err := executeRoot(t, "--api-key", "from-flag", "--server-url", server.URL, "raw", "list-item-files", "--space-id", "1", "--board-id", "2", "--item-id", "3")
	if err != nil {
		t.Fatal(err)
	}
	var files []map[string]any
	if err := json.Unmarshal([]byte(out), &files); err != nil || len(files) != 1 {
		t.Fatalf("list item files output = %q, decode error = %v", out, err)
	}
	if strings.Contains(out, `"data"`) || strings.Contains(out, `"hasMore"`) {
		t.Fatalf("bare array was wrapped as a paged response: %s", out)
	}
}

func TestRawDownloadLinkPrintsSingleJSONDocument(t *testing.T) {
	server, _ := rawRecorder(t)
	defer server.Close()
	out, err := executeRoot(t, "--api-key", "from-flag", "--server-url", server.URL, "raw", "get-item-file-download", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4")
	if err != nil {
		t.Fatal(err)
	}
	const signedURL = "https://download.example.test/file?signature=one"
	if strings.Count(out, signedURL) != 1 {
		t.Fatalf("signed URL appeared %d times, want once: %s", strings.Count(out, signedURL), out)
	}
	decoder := json.NewDecoder(strings.NewReader(out))
	var response map[string]any
	if err := decoder.Decode(&response); err != nil {
		t.Fatal(err)
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		t.Fatalf("download command printed more than one JSON response: %v", err)
	}
}

func TestRawHelpIsDeterministicAndListsAllOperations(t *testing.T) {
	first, err := executeRoot(t, "raw", "--help")
	if err != nil {
		t.Fatal(err)
	}
	second, err := executeRoot(t, "raw", "--help")
	if err != nil {
		t.Fatal(err)
	}
	if first != second {
		t.Fatal("raw help changed between identical command constructions")
	}
	for operationID := range loadRawOperations(t) {
		if !strings.Contains(first, camelFlag(operationID)) {
			t.Fatalf("raw help omits %s", camelFlag(operationID))
		}
	}
}

// Plaky ignored the header when it was observed, so the help must not suggest
// that a key makes a repeated write safe.
// The operation description is the one text that carries the live safety
// facts. `raw <op> --help` prints it as it stands in the metadata, where the
// raw MCP tool description and the docs index also read it.
func TestRawHelpStatesTheOperationDescription(t *testing.T) {
	operations := loadRawOperations(t)
	if len(operations) != 35 {
		t.Fatalf("metadata lists %d operations", len(operations))
	}
	for _, operation := range operations {
		name := camelFlag(operation.OperationID)
		t.Run(name, func(t *testing.T) {
			if strings.TrimSpace(operation.Description) == "" || operation.Description == operation.Summary {
				t.Fatalf("metadata description %q is not a description", operation.Description)
			}
			root, err := NewRootCommand()
			if err != nil {
				t.Fatal(err)
			}
			cmd, _, err := root.Find([]string{"raw", name})
			if err != nil || cmd.Name() != name {
				t.Fatalf("raw %s: %v", name, err)
			}
			if cmd.Long != operation.Description || cmd.Short != operation.Summary {
				t.Fatalf("Long %q, Short %q; want %q, %q", cmd.Long, cmd.Short, operation.Description, operation.Summary)
			}
			help, err := executeRoot(t, "raw", name, "--help")
			if err != nil || !strings.HasPrefix(help, operation.Description+"\n\nUsage:\n") {
				t.Fatalf("help does not open with the description (%v):\n%s", err, help)
			}
		})
	}
	listing, err := executeRoot(t, "raw", "--help")
	if err != nil || !strings.Contains(listing, operations["overrideSubscriptions"].Summary) || strings.Contains(listing, operations["overrideSubscriptions"].Description) {
		t.Fatalf("raw --help lists commands by summary (%v):\n%s", err, listing)
	}
}

func TestIdempotencyKeyHelpStatesWhatTheHeaderDoes(t *testing.T) {
	root, err := NewRootCommand()
	if err != nil {
		t.Fatal(err)
	}
	rawCommands, curatedCommands := 0, 0
	var visit func(cmd *cobra.Command)
	visit = func(cmd *cobra.Command) {
		if flag := cmd.Flags().Lookup("idempotency-key"); flag != nil {
			if cmd.Parent().Name() == "raw" {
				rawCommands++
			} else {
				curatedCommands++
			}
			for _, fact := range []string{"Forwarded as the Idempotency-Key header", "Printable ASCII only (U+0020 to U+007E)", "observed not to deduplicate on it (2026-11-29)", "never retries a write"} {
				if !strings.Contains(flag.Usage, fact) {
					t.Errorf("%s --idempotency-key help %q omits %q", cmd.CommandPath(), flag.Usage, fact)
				}
			}
		}
		for _, child := range cmd.Commands() {
			visit(child)
		}
	}
	visit(root)
	if rawCommands != 12 || curatedCommands != 4 {
		t.Fatalf("commands with --idempotency-key: raw %d, curated %d", rawCommands, curatedCommands)
	}
}

func withoutFlag(args []string, name string) []string {
	out := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		if args[i] == name {
			if i+1 < len(args) && !strings.HasPrefix(args[i+1], "--") {
				i++
			}
			continue
		}
		if strings.HasPrefix(args[i], name+"=") {
			continue
		}
		out = append(out, args[i])
	}
	return out
}

func TestRawCreateItemBodySources(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	t.Run("@file", func(t *testing.T) {
		server, rec := rawRecorder(t)
		defer server.Close()
		path := t.TempDir() + "/payload.json"
		if err := os.WriteFile(path, []byte(`{"title":"From file"}`), 0o600); err != nil {
			t.Fatalf("write payload: %v", err)
		}
		_, err := executeRoot(t, "--api-key", "from-flag", "--server-url", server.URL,
			"raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "@"+path)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if rec.body["title"] != "From file" {
			t.Fatalf("body = %#v", rec.body)
		}
	})

	t.Run("@- stdin", func(t *testing.T) {
		server, rec := rawRecorder(t)
		defer server.Close()
		_, err := executeRootWithInput(t, bytes.NewBufferString(`{"title":"From stdin"}`),
			"--api-key", "from-flag", "--server-url", server.URL,
			"raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "@-")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if rec.body["title"] != "From stdin" {
			t.Fatalf("body = %#v", rec.body)
		}
	})

	t.Run("@missing-file errors before calling API", func(t *testing.T) {
		server, rec := rawRecorder(t)
		defer server.Close()
		missing := t.TempDir() + "/does-not-exist.json"
		_, err := executeRoot(t, "--api-key", "from-flag", "--server-url", server.URL,
			"raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "@"+missing)
		if err == nil {
			t.Fatal("expected error for missing body file")
		}
		if !strings.Contains(err.Error(), "read --body file") {
			t.Fatalf("error = %v", err)
		}
		if rec.calls.Load() != 0 {
			t.Fatal("API reached despite unreadable body file")
		}
	})
}

func jsonEqual(a, b any) bool {
	ab, err := json.Marshal(a)
	if err != nil {
		return false
	}
	bb, err := json.Marshal(b)
	if err != nil {
		return false
	}
	return bytes.Equal(ab, bb)
}
