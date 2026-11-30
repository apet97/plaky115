package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
)

type workflowTransport func(*http.Request) (*http.Response, error)

func (f workflowTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func useWorkflowTransport(t *testing.T, transport workflowTransport) {
	t.Helper()
	original := http.DefaultTransport
	http.DefaultTransport = transport
	t.Cleanup(func() { http.DefaultTransport = original })
	t.Setenv("PLAKY115_API_KEY", "fixture")
}

func workflowResponse(status int, raw string) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(raw))}
}

func TestCuratedItemCommandsOnWire(t *testing.T) {
	const item = "/v1/public/spaces/1/boards/2/items/3"
	for _, tc := range []struct {
		name, method, path, body, key string
		args                          []string
	}{
		{"items-move-to-group", "PATCH", item + "/group", `{"itemGroupId":9223372036854775807}`, "once", []string{"--item-id", "3", "--item-group-id", "9223372036854775807", "--idempotency-key", "once"}},
		{"items-get-subscriptions", "GET", item + "/subscriptions", "", "", []string{"--item-id", "3"}},
		{"items-override-subscriptions", "PUT", item + "/subscriptions", `{"teamIds":[],"userIds":[0,9223372036854775807]}`, "once", []string{"--item-id", "3", "--user-id", "0", "--user-id", "9223372036854775807", "--idempotency-key", "once", "--confirm"}},
		{"items-override-subscriptions", "PUT", item + "/subscriptions", `{"teamIds":[5,6],"userIds":[]}`, "", []string{"--item-id", "3", "--team-id", "5", "--team-id", "6", "--confirm"}},
		{"items-override-subscriptions", "PUT", item + "/subscriptions", `{"teamIds":[],"userIds":[]}`, "", []string{"--item-id", "3", "--clear", "--confirm"}},
		// Duplicates and order are the caller's, as for a raw body.
		{"items-override-subscriptions", "PUT", item + "/subscriptions", `{"teamIds":[9007199254740993],"userIds":[7,5,5]}`, "", []string{"--item-id", "3", "--user-id", "7", "--user-id", "5", "--user-id", "5", "--team-id", "9007199254740993", "--confirm"}},
		{"items-create-simple", "POST", strings.TrimSuffix(item, "/3"), `{"subscribedTeamIds":[7],"subscribedUserIds":[9223372036854775807,4],"title":"hello"}`, "", []string{"--title", "hello", "--subscribed-team-id", "7", "--subscribed-user-id", "9223372036854775807", "--subscribed-user-id", "4"}},
		{"items-create-simple", "POST", strings.TrimSuffix(item, "/3"), `{"subscribedUserIds":[1],"title":"hello"}`, "", []string{"--title", "hello", "--subscribed-user-id", "1"}},
		{"items-create-simple", "POST", strings.TrimSuffix(item, "/3"), `{"title":"hello"}`, "", []string{"--title", "hello"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
				calls++
				var body []byte
				if r.Body != nil {
					var err error
					body, err = io.ReadAll(r.Body)
					if err != nil {
						return nil, err
					}
				}
				if r.Method != tc.method || r.URL.Path != tc.path || string(body) != tc.body || r.Header.Get("Idempotency-Key") != tc.key {
					t.Fatalf("got %s %s body %s key %q", r.Method, r.URL.Path, body, r.Header.Get("Idempotency-Key"))
				}
				status := http.StatusOK
				if tc.name == "items-create-simple" {
					status = http.StatusCreated
				}
				return workflowResponse(status, `{"id":1}`), nil
			})
			args := append([]string{tc.name, "--space-id", "1", "--board-id", "2"}, tc.args...)
			out, err := executeRoot(t, args...)
			if err != nil || calls != 1 || !json.Valid([]byte(out)) {
				t.Fatalf("calls %d, out %s, err %v", calls, out, err)
			}
		})
	}
}

func TestCuratedItemValidationAndDryRuns(t *testing.T) {
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) { t.Fatal("unexpected request"); return nil, nil })
	for _, tc := range []struct {
		command, flags, want string
		valid                bool
	}{
		{"items-move-to-group", "--item-id 3 --item-group-id 04 --dry-run", "--item-group-id", false},
		{"items-move-to-group", "--item-id 3 --item-group-id 4 --dry-run", "moveItemToGroup", true},
		{"items-get-subscriptions", "--item-id -2", "--item-id", false},
		{"items-override-subscriptions", "--item-id 3 --dry-run", "--clear", false},
		{"items-override-subscriptions", "--item-id 3 --team-id 5", "--confirm", false},
		{"items-override-subscriptions", "--item-id 3 --team-id 5 --clear --dry-run", "--clear", false},
		{"items-override-subscriptions", "--item-id 3 --user-id 01 --dry-run", "--user-id", false},
		{"items-override-subscriptions", "--item-id 3 --user-id 5 --user-id abc --dry-run", "--user-id", false},
		{"items-override-subscriptions", "--item-id 3 --team-id 1.5 --dry-run", "--team-id", false},
		{"items-override-subscriptions", "--item-id 3 --team-id 5,6 --dry-run", "--team-id", false},
		{"items-create-simple", "--title example --subscribed-user-id +1 --dry-run", "--subscribed-user-id", false},
		{"items-override-subscriptions", "--item-id 3 --clear --dry-run", `"teamIds": []`, true},
		{"items-create-simple", "--title example --subscribed-user-id 9223372036854775808 --dry-run", "--subscribed-user-id", false},
		{"items-create-simple", "--title example --subscribed-team-id -1 --dry-run", "--subscribed-team-id", false},
		{"item-groups-create", "--title example --color #123 --dry-run", "--color", false},
		{"item-groups-create", "--title " + strings.Repeat("界", 256) + " --color #123abc --dry-run", "--title", false},
		{"item-groups-create", "--title " + strings.Repeat("界", 255) + " --color #123abc --dry-run", "createItemGroup", true},
		{"reactions-replace", `--item-id 3 --comment-id 4 --body {"reactions":[{"value":""}]} --dry-run`, "value", false},
		{"reactions-replace", `--item-id 3 --comment-id 4 --body {"reactions":[]} --dry-run`, "replaceCommentReactions", true},
	} {
		args := append([]string{tc.command, "--space-id", "1", "--board-id", "2"}, strings.Fields(tc.flags)...)
		out, err := executeRoot(t, args...)
		if (err == nil) != tc.valid || !strings.Contains(out+fmt.Sprint(err), tc.want) {
			t.Fatalf("%v: out %s, err %v", args, out, err)
		}
	}
}

func TestFindResumesWithFixedPageSize(t *testing.T) {
	var pages []int
	useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
		size, _ := strconv.Atoi(r.URL.Query().Get("pageSize"))
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		pages = append(pages, page)
		if size != 100 || page < 1 || page > 3 {
			t.Fatalf("query %s", r.URL.RawQuery)
		}
		var data []map[string]any
		for i := (page - 1) * size; i < min(page*size, 205); i++ {
			data = append(data, map[string]any{"id": i, "title": "item"})
		}
		raw, _ := json.Marshal(map[string]any{"data": data, "hasMore": page < 3})
		return workflowResponse(200, string(raw)), nil
	})
	args := []string{"find", "--space-id", "1", "--board-id", "2", "--type", "item", "--query", "item"}
	var ids []int
	run := func(extra ...string) (int, int) {
		out, err := executeRoot(t, append(append([]string{}, args...), extra...)...)
		if err != nil {
			t.Fatal(err)
		}
		var report struct {
			Data         []struct{ ID int }
			Continuation *struct{ Page, Index int }
			Truncated    bool
		}
		if err := json.Unmarshal([]byte(out), &report); err != nil {
			t.Fatal(err)
		}
		for _, item := range report.Data {
			ids = append(ids, item.ID)
		}
		if report.Truncated {
			return report.Continuation.Page, report.Continuation.Index
		}
		return 0, 0
	}
	page, index := run("--limit", "202")
	if page != 3 || index != 2 {
		t.Fatalf("cursor = %d,%d", page, index)
	}
	page, index = run("--page", strconv.Itoa(page), "--page-index", strconv.Itoa(index), "--limit", "5")
	if page != 0 || index != 0 || len(ids) != 205 || fmt.Sprint(pages) != "[1 2 3 3]" {
		t.Fatalf("%d ids, pages %v, final cursor %d,%d", len(ids), pages, page, index)
	}
	for i, id := range ids {
		if id != i {
			t.Fatalf("record %d = %d", i, id)
		}
	}
}

func TestBulkCancellationAndOrderedPartialReport(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	calls := 0
	useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
		calls++
		if !strings.HasSuffix(r.URL.Path, fmt.Sprintf("/%d/fields", calls)) {
			t.Fatalf("unexpected order %s", r.URL.Path)
		}
		switch calls {
		case 1:
			return workflowResponse(200, "{}"), nil
		case 2:
			return workflowResponse(422, "invalid field"), nil
		case 3:
			return workflowResponse(408, "timed out"), nil
		case 4:
			return workflowResponse(429, "rate limited"), nil
		case 5:
			return workflowResponse(503, "unavailable"), nil
		case 6:
			return workflowResponse(202, "{}"), nil
		case 7:
			cancel()
			return nil, io.ErrUnexpectedEOF
		default:
			t.Fatal("dispatched after cancellation")
			return nil, nil
		}
	})
	payload := []map[string]any{}
	for i := 1; i <= 8; i++ {
		payload = append(payload, map[string]any{"spaceId": 1, "boardId": 2, "itemId": i, "body": map[string]any{}})
	}
	raw, _ := json.Marshal(payload)
	path := filepath.Join(t.TempDir(), "updates.json")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	var out, stderr bytes.Buffer
	code := RunContext(ctx, []string{"items-bulk-update", "--file", path}, &out, &stderr)
	var rows []struct {
		ItemID, Status              string
		Attempted, MayHaveCommitted *bool
	}
	if err := json.Unmarshal(out.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	if code == 0 || calls != 7 || len(rows) != 8 || !strings.Contains(stderr.String(), "7 of 8") {
		t.Fatalf("exit %d, calls %d, report %v, stderr %s", code, calls, rows, &stderr)
	}
	for i, want := range []string{"completed", "failed", "ambiguous", "ambiguous", "ambiguous", "ambiguous", "ambiguous", "unattempted"} {
		if rows[i].Status != want || rows[i].ItemID != strconv.Itoa(i+1) || rows[i].Attempted == nil || *rows[i].Attempted != (i < calls) || rows[i].MayHaveCommitted == nil || *rows[i].MayHaveCommitted != (want == "ambiguous") {
			t.Fatalf("row %d = %v", i, rows[i])
		}
	}
}

func TestOfflineCommandsAndMissingAPIKey(t *testing.T) {
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) { t.Fatal("offline command reached HTTP"); return nil, nil })
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")
	for _, args := range [][]string{{"help"}, {"completion", "bash"}, {"doctor"}, {"--timeout", "0s", "doctor"}} {
		out, err := executeRoot(t, args...)
		if err != nil || out == "" {
			t.Fatalf("%v: %v", args, err)
		}
	}
	if _, err := executeRoot(t, "raw", "get-current-user"); err == nil || !strings.Contains(err.Error(), "PLAKY115_API_KEY") {
		t.Fatalf("missing credentials: %v", err)
	}
}

func TestErrorJSONRedactsResponseHeadersAndExposesRetryAfter(t *testing.T) {
	secret := "plk_" + "fixtureABC"
	calls := 0
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) {
		calls++
		r := workflowResponse(429, secret)
		r.Header.Set("X-Request-ID", secret+"\nheader")
		r.Header.Set("Retry-After", "123")
		return r, nil
	})
	var stdout, stderr bytes.Buffer
	code := Run([]string{"--json", "--max-retries", "0", "raw", "get-current-user"}, &stdout, &stderr)
	var envelope struct {
		Error struct {
			RequestID    string
			RetryAfterMs int64
		}
	}
	if err := json.Unmarshal(stderr.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if code == 0 || calls != 1 || strings.Contains(stderr.String(), secret) || envelope.Error.RequestID != "[REDACTED_PLAKY_API_KEY]\\u000Aheader" || envelope.Error.RetryAfterMs != 60000 {
		t.Fatalf("unsafe or incomplete error envelope; code %d, calls %d", code, calls)
	}
}

func TestSensitiveDownloadErrorsInTextAndJSON(t *testing.T) {
	const link = "https://fixture.invalid/private?sig=sensitive"
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) {
		r := workflowResponse(403, "private body "+link)
		r.Header.Set("X-Request-Id", link)
		r.Header.Set("Retry-After", "60")
		return r, nil
	})
	for _, asJSON := range []bool{false, true} {
		args := []string{"item-files-download-link", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4"}
		if asJSON {
			args = append(args, "--json")
		}
		var out, stderr bytes.Buffer
		if Run(args, &out, &stderr) == 0 || out.Len() != 0 {
			t.Fatal("download error reported success")
		}
		message := "plaky API error (status=403, request=[REDACTED]): item file download failed"
		if asJSON {
			var envelope struct{ Error map[string]any }
			if err := json.Unmarshal(stderr.Bytes(), &envelope); err != nil {
				t.Fatal(err)
			}
			want := map[string]any{"category": "api", "message": message, "status": float64(403), "requestId": "[REDACTED]"}
			if !reflect.DeepEqual(envelope.Error, want) {
				t.Fatal("incorrect sensitive JSON error")
			}
		} else if stderr.String() != message+"\n" {
			t.Fatal("incorrect sensitive text error")
		}
	}
}

func TestOverrideSubscriptionsUnconfirmed(t *testing.T) {
	calls := 0
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) {
		calls++
		r := workflowResponse(202, `{"ok":true}`)
		r.Header.Set("X-Request-Id", "req-202")
		return r, nil
	})
	var out, stderr bytes.Buffer
	code := Run([]string{"--json", "items-override-subscriptions", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--clear", "--confirm"}, &out, &stderr)
	var envelope struct {
		Error struct {
			Category, RequestID         string
			Status                      int
			Attempted, MayHaveCommitted bool
		}
	}
	if err := json.Unmarshal(stderr.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	e := envelope.Error
	if code == 0 || out.Len() != 0 || calls != 1 || e.Category != "ambiguous" || e.Status != 202 || e.RequestID != "req-202" || !e.Attempted || !e.MayHaveCommitted {
		t.Fatalf("exit %d, calls %d, stdout %q, error %v", code, calls, out.String(), e)
	}
}

func TestBulkSetupFailurePrecedesDispatch(t *testing.T) {
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) { t.Fatal("unexpected dispatch"); return nil, nil })
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")
	path := filepath.Join(t.TempDir(), "updates.json")
	if err := os.WriteFile(path, []byte(`[{"spaceId":1,"boardId":2,"itemId":3,"body":{}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	var out, stderr bytes.Buffer
	if Run([]string{"items-bulk-update", "--file", path}, &out, &stderr) == 0 {
		t.Fatal("expected setup failure")
	}
	var rows []map[string]any
	if err := json.Unmarshal(out.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0]["status"] != "failed" || rows[0]["attempted"] != false || rows[0]["mayHaveCommitted"] != false {
		t.Fatalf("pre-dispatch receipt %v", rows)
	}
}

// A --dry-run plan describes the request execution would send, so a body the
// operation's schema refuses fails the preview exactly as it fails execution:
// same text, same exit status, no request. The curated flags let through
// nothing the generated schemas refuse today, so each case installs a schema
// that refuses the command's body.
func TestCuratedDryRunFailsWhereExecutionFails(t *testing.T) {
	batch := filepath.Join(t.TempDir(), "batch.json")
	if err := os.WriteFile(batch, []byte(`[{"spaceId":1,"boardId":2,"itemId":3,"body":{"name":"n"}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	item := []string{"--space-id", "1", "--board-id", "2", "--item-id", "3"}
	for _, test := range []struct {
		schema *plakysdk.BodySchema
		args   []string
		// wantBody is the body the generated schema lets through, as both
		// the plan and the request state it.
		wantBody string
	}{
		{&plakysdk.CreateItemBody, []string{"items-create-simple", "--space-id", "1", "--board-id", "2", "--title", "t", "--subscribed-user-id", "5"}, `{"subscribedUserIds":[5],"title":"t"}`},
		{&plakysdk.MoveItemToGroupBody, append([]string{"items-move-to-group", "--item-group-id", "9223372036854775807"}, item...), `{"itemGroupId":9223372036854775807}`},
		{&plakysdk.OverrideSubscriptionsBody, append([]string{"items-override-subscriptions", "--user-id", "5", "--confirm"}, item...), `{"teamIds":[],"userIds":[5]}`},
		{&plakysdk.CreateItemCommentBody, append([]string{"comments-add", "--text", "hi"}, item...), `{"text":"hi"}`},
		{&plakysdk.CreateItemGroupBody, []string{"item-groups-create", "--space-id", "1", "--board-id", "2", "--title", "t", "--color", "#112233", "--ranking", "r"}, `{"color":"#112233","ranking":"r","title":"t"}`},
		{&plakysdk.ReplaceCommentReactionsBody, append([]string{"reactions-replace", "--comment-id", "4", "--body", `{"reactions":[{"value":"x"}]}`}, item...), `{"reactions":[{"value":"x"}]}`},
		{&plakysdk.UpdateItemFieldsBody, []string{"items-bulk-update", "--file", batch}, ""},
	} {
		t.Run(test.args[0], func(t *testing.T) {
			server, rec := rawRecorder(t)
			defer server.Close()
			t.Setenv("PLAKY115_API_KEY", "ci-stub-key")
			run := func(extra ...string) (int, string, string) {
				var stdout, stderr bytes.Buffer
				code := Run(append(append([]string{"--server-url", server.URL}, test.args...), extra...), &stdout, &stderr)
				return code, stdout.String(), stderr.String()
			}

			if test.wantBody != "" {
				code, plan, stderr := run("--dry-run")
				var planned struct {
					Payload struct{ Body json.RawMessage }
				}
				if err := json.Unmarshal([]byte(plan), &planned); err != nil || code != 0 || rec.calls.Load() != 0 {
					t.Fatalf("plan: exit %d, %v, stdout %s, stderr %s", code, err, plan, stderr)
				}
				var compact bytes.Buffer
				if err := json.Compact(&compact, planned.Payload.Body); err != nil || compact.String() != test.wantBody {
					t.Fatalf("planned body %s (%v), want %s", &compact, err, test.wantBody)
				}
				run()
				if rec.calls.Load() != 1 || string(rec.rawBody) != test.wantBody {
					t.Fatalf("%d request(s) with body %s, want the planned %s", rec.calls.Load(), rec.rawBody, test.wantBody)
				}
				rec.calls.Store(0)
			}

			generated := *test.schema
			*test.schema = plakysdk.BodySchema{Required: true, Fields: []plakysdk.BodyField{{Name: "probe", Required: true}}}
			t.Cleanup(func() { *test.schema = generated })
			code, stdout, stderr := run()
			dryCode, dryStdout, dryStderr := run("--dry-run")
			// The bulk report quotes the refusal inside a JSON string.
			if code != ExitError || !strings.Contains(strings.ReplaceAll(stdout+stderr, `\"`, `"`), `JSON body property "probe" is required`) || rec.calls.Load() != 0 {
				t.Fatalf("execution: exit %d, %d request(s), stdout %s, stderr %s", code, rec.calls.Load(), stdout, stderr)
			}
			if dryCode != code || dryStdout != stdout || dryStderr != stderr {
				t.Fatalf("the preview differs from execution:\npreview   exit %d, stdout %s, stderr %s\nexecution exit %d, stdout %s, stderr %s", dryCode, dryStdout, dryStderr, code, stdout, stderr)
			}
		})
	}
}

func TestRawPathAndUserFiltersFailBeforeDispatch(t *testing.T) {
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) { t.Fatal("unexpected dispatch"); return nil, nil })
	for _, segment := range []string{"", ".", ".."} {
		_, err := executeRoot(t, "raw", "update-item-field", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-field-key", segment, "--body", "{}")
		if err == nil {
			t.Fatal("invalid item field key accepted")
		}
	}
	for _, flags := range [][]string{{"--status", "UNKNOWN"}, {"--type", "UNKNOWN"}, {"--emails", "a@example.test", "--emails", "a@example.test"}} {
		if _, err := executeRoot(t, append([]string{"raw", "list-users"}, flags...)...); err == nil {
			t.Fatalf("invalid list-users arguments accepted: %v", flags)
		}
	}
}
