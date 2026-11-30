package cli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/apet97/plaky115-cli/internal/cli/raw"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

func TestGeneratedRawRootRejectsUnknownSubcommandWithoutAWrapper(t *testing.T) {
	// Cobra checks subcommand names only on a parentless command, so the
	// generated group is mounted the way the root command mounts it.
	parent := &cobra.Command{Use: "plaky115", SilenceUsage: true, SilenceErrors: true}
	parent.AddCommand(raw.NewRawRoot(func(*cobra.Command) (*plakysdk.Client, error) { return nil, errors.New("unused") }))
	var stdout, stderr bytes.Buffer
	parent.SetOut(&stdout)
	parent.SetErr(&stderr)
	parent.SetArgs([]string{"raw", "get-curent-user"})
	if err := parent.Execute(); err == nil || !strings.Contains(err.Error(), `unknown command "get-curent-user" for "plaky115 raw"`) || stdout.Len() != 0 {
		t.Fatalf("error %v, stdout %q", err, &stdout)
	}
}

func TestRunJSONErrorEnvelopeOnStderr(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := Run([]string{"--json", "--api-key", "ci-stub", "raw", "create-item", "--space-id", "1", "--board-id", "2"}, &stdout, &stderr)
	if code != 1 {
		t.Fatalf("expected exit code 1, got %d (stderr=%q)", code, stderr.String())
	}
	if !strings.Contains(stderr.String(), `"error"`) {
		t.Fatalf("expected JSON error envelope on stderr, got: %q", stderr.String())
	}
}

func TestRunTextErrorOnStderr(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := Run([]string{"--api-key", "ci-stub", "raw", "create-item", "--space-id", "1", "--board-id", "2"}, &stdout, &stderr)
	if code != 1 {
		t.Fatalf("expected exit code 1, got %d", code)
	}
	if strings.Contains(stderr.String(), `"error"`) {
		t.Fatalf("expected plain text error (no JSON envelope), got: %q", stderr.String())
	}
}

func TestRunPartialBatchReportsInvalidEntries(t *testing.T) {
	path := filepath.Join(t.TempDir(), "batch.json")
	if err := os.WriteFile(path, []byte(`[{"spaceId":1,"boardId":1,"itemId":2,"body":{}},{"spaceId":1,"boardId":1,"itemId":"01","body":{}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	var out, stderr bytes.Buffer
	code := Run([]string{"items-bulk-update", "--file", path}, &out, &stderr)
	if code == 0 || !strings.Contains(out.String(), "\"unattempted\"") || !strings.Contains(out.String(), "\"failed\"") {
		t.Fatalf("exit %d, report %s, stderr %s", code, &out, &stderr)
	}
}

// A bulk entry body is checked against the updateItemFields schema before any
// entry is written, exactly as raw --body is. The operation states no property
// constraint today, so the test installs one to observe the check.
func TestBulkUpdateChecksEveryBodyAgainstTheOperationSchemaBeforeWriting(t *testing.T) {
	generated := plakysdk.UpdateItemFieldsBody
	plakysdk.UpdateItemFieldsBody = plakysdk.BodySchema{Required: true, Fields: []plakysdk.BodyField{
		{Name: "name", Required: true, Kind: plakysdk.BodyString, MinLength: 1},
		{Name: "groupId", Kind: plakysdk.BodyID},
		{Name: "watchers", Kind: plakysdk.BodyIDArray},
		{Name: "file", Kind: plakysdk.BodyString, FileName: true},
	}}
	t.Cleanup(func() { plakysdk.UpdateItemFieldsBody = generated })

	var sent []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		sent = append(sent, string(raw))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":2}`))
	}))
	defer server.Close()
	run := func(batch string) (int, string) {
		path := filepath.Join(t.TempDir(), "batch.json")
		if err := os.WriteFile(path, []byte(batch), 0600); err != nil {
			t.Fatal(err)
		}
		var out, stderr bytes.Buffer
		code := Run([]string{"--api-key", "ci-stub", "--server-url", server.URL, "items-bulk-update", "--file", path}, &out, &stderr)
		return code, out.String()
	}

	code, report := run(`[{"spaceId":1,"boardId":1,"itemId":2,"body":{"name":"ok"}},{"spaceId":1,"boardId":1,"itemId":3,"body":{"name":""}}]`)
	if code != 1 || len(sent) != 0 || !strings.Contains(report, `bulk update /1/body: JSON body property \"name\" must have at least 1 character(s)`) || !strings.Contains(report, `"unattempted"`) {
		t.Fatalf("exit %d, requests %v, report %s", code, sent, report)
	}

	code, report = run(`[{"spaceId":1,"boardId":1,"itemId":2,"body":{"name":"ok","groupId":"9223372036854775807"}}]`)
	if code != 0 || len(sent) != 1 || sent[0] != `{"groupId":9223372036854775807,"name":"ok"}` {
		t.Fatalf("exit %d, requests %v, report %s", code, sent, report)
	}

	// An ID array and a file name in an entry follow the same rules.
	for _, body := range []string{`{"name":"ok","watchers":[5,"abc"]}`, `{"name":"ok","watchers":null}`, `{"name":"ok","file":"a/b"}`, `{"name":"ok","file":".."}`} {
		code, report = run(`[{"spaceId":1,"boardId":1,"itemId":2,"body":{"name":"ok"}},{"spaceId":1,"boardId":1,"itemId":3,"body":` + body + `}]`)
		if code != 1 || len(sent) != 1 || !strings.Contains(report, `bulk update /1/body: JSON body property`) || !strings.Contains(report, `"unattempted"`) {
			t.Fatalf("%s: exit %d, requests %v, report %s", body, code, sent, report)
		}
	}
	code, report = run(`[{"spaceId":1,"boardId":1,"itemId":2,"body":{"name":"ok","watchers":["9223372036854775807",5,5],"file":"a.txt"}}]`)
	if code != 0 || len(sent) != 2 || sent[1] != `{"file":"a.txt","name":"ok","watchers":[9223372036854775807,5,5]}` {
		t.Fatalf("exit %d, requests %v, report %s", code, sent, report)
	}
}

// A configured key made only of digits also occurs inside ordinary numbers and
// IDs. Redaction may rewrite free text and string fields. It never rewrites a
// number, and what the CLI prints as JSON stays JSON.
func TestDigitsOnlyKeyLeavesNumbersAndJSONIntact(t *testing.T) {
	const (
		key    = "123456789"
		id     = "91234567893" // contains the key
		marked = "9[REDACTED_PLAKY_API_KEY]3"
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "/items/7") {
			_, _ = w.Write([]byte(`{"id":7}`))
			return
		}
		w.Header().Set("X-Request-ID", "req-"+id)
		w.Header().Set("Retry-After", "2")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"errorCode":` + id + `,"errorLabel":"LABEL_` + id + `","message":"item ` + id + ` not found","status":400,` +
			`"violations":[{"fieldName":"field` + id + `","message":"id ` + id + `"}]}`))
	}))
	defer server.Close()
	t.Setenv("PLAKY115_API_KEY", key)
	run := func(args ...string) (int, string, string) {
		var stdout, stderr bytes.Buffer
		code := Run(append([]string{"--server-url", server.URL, "--max-retries", "0"}, args...), &stdout, &stderr)
		return code, stdout.String(), stderr.String()
	}
	// decode reads one JSON value and nothing after it, keeping every number
	// as the digits that were printed.
	decode := func(text string, into any) {
		t.Helper()
		decoder := json.NewDecoder(strings.NewReader(text))
		decoder.UseNumber()
		if err := decoder.Decode(into); err != nil {
			t.Fatalf("not JSON: %v: %s", err, text)
		}
		if decoder.More() {
			t.Fatalf("more than one JSON value: %s", text)
		}
	}
	get := []string{"raw", "get-item", "--space-id", "1", "--board-id", "2", "--item-id", id}

	// Text mode prints the body as free text, so the key's digits go.
	code, stdout, stderr := run(get...)
	if code != ExitAPI || stdout != "" || strings.Contains(stderr, key) || !strings.Contains(stderr, "status=400") {
		t.Fatalf("text: exit %d, stdout %q, stderr %s", code, stdout, stderr)
	}

	// The envelope is one JSON object. Its numbers are exact, its strings
	// are redacted.
	code, stdout, stderr = run(append([]string{"--json"}, get...)...)
	var envelope struct {
		Error struct {
			Message      string
			Category     string
			Status       json.Number
			Code         json.Number
			RetryAfterMs json.Number
			RequestID    string `json:"requestId"`
			Label        string
			Violations   []plakysdk.Violation
		}
	}
	decode(stderr, &envelope)
	got := envelope.Error
	if code != ExitAPI || stdout != "" || got.Category != "api" || got.Status != "400" || got.Code != id || got.RetryAfterMs != "2000" {
		t.Fatalf("envelope numbers: exit %d, stdout %q, %s", code, stdout, stderr)
	}
	if got.RequestID != "req-"+marked || got.Label != "LABEL_"+marked || strings.Contains(got.Message, key) ||
		!reflect.DeepEqual(got.Violations, []plakysdk.Violation{{FieldName: "field" + marked, Message: "id " + marked}}) {
		t.Fatalf("envelope strings: %s", stderr)
	}

	// The bulk report is one JSON array. An item ID is the caller's own
	// input and is reported exactly; the failure text is redacted.
	path := filepath.Join(t.TempDir(), "batch.json")
	if err := os.WriteFile(path, []byte(`[{"spaceId":1,"boardId":2,"itemId":`+id+`,"body":{}},{"spaceId":1,"boardId":2,"itemId":"7","body":{}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr = run("--json", "items-bulk-update", "--file", path)
	var report []struct {
		ItemID           any `json:"itemId"`
		Status           string
		Detail           string
		Attempted        bool
		MayHaveCommitted bool
	}
	decode(stdout, &report)
	// One entry rejected and one completed: no write is left in doubt.
	if code != ExitAPI || len(report) != 2 || report[0].ItemID != id || report[0].Status != "failed" || !report[0].Attempted || report[0].MayHaveCommitted ||
		strings.Contains(report[0].Detail, key) || !strings.Contains(report[0].Detail, marked) ||
		report[1].ItemID != "7" || report[1].Status != "completed" {
		t.Fatalf("bulk report: exit %d, %s", code, stdout)
	}
	var partial struct {
		Error struct {
			Category          string
			Incomplete, Total json.Number
		}
	}
	decode(stderr, &partial)
	if partial.Error.Category != "partial" || partial.Error.Incomplete != "1" || partial.Error.Total != "2" {
		t.Fatalf("bulk envelope: %s", stderr)
	}
}

// reflectingServer answers every request with the caller's API key in the
// error body and in X-Request-ID, as a misbehaving upstream or proxy could.
func reflectingServer(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("X-API-Key")
		message, _ := json.Marshal("bad key " + key)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-ID", "req-"+key)
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"errorCode":4030,"errorLabel":"FORBIDDEN ` + key + `","message":` + string(message) + `,"violations":[{"fieldName":"` + key + `","message":` + string(message) + `}]}`))
	}))
	t.Cleanup(server.Close)
	return server
}

// The errors the CLI builds itself quote what the caller or the API gave, and
// that can hold the configured key too.
func TestConfiguredAPIKeyIsRedactedInErrorsTheCLIBuilds(t *testing.T) {
	const key = "not-a-prefixed-fixture-value"
	// A list whose second page has a column the header does not.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case !strings.HasSuffix(r.URL.Path, "/items"):
			_, _ = w.Write([]byte(`{"id":2,"fields":[]}`))
		case r.URL.Query().Get("page") == "2":
			_, _ = w.Write([]byte(`{"data":[{"id":2,"` + key + `":1}],"hasMore":false}`))
		default:
			_, _ = w.Write([]byte(`{"data":[{"id":1}],"hasMore":true}`))
		}
	}))
	t.Cleanup(server.Close)
	file := func(text string) string {
		path := filepath.Join(t.TempDir(), "input.json")
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	entry := func(id, body string) string {
		return `[{"spaceId":1,"boardId":2,"itemId":` + id + `,"body":` + body + `}]`
	}
	commands := map[string][]string{
		"unknown flag":          {"doctor", "--" + key},
		"unknown command":       {"raw", key},
		"duplicate property":    {"raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", `{"` + key + `":1,"` + key + `":2}`},
		"missing file":          {"items-bulk-update", "--file", "/nonexistent/" + key},
		"schema change":         {"items-export", "--space-id", "1", "--board-id", "2", "--format", "csv", "--page-size", "1"},
		"bulk item ID, text":    {"items-bulk-update", "--file", file(entry(`"`+key+`"`, "{}"))},
		"bulk item ID, object":  {"items-bulk-update", "--file", file(entry(`{"`+key+`":1}`, "{}"))},
		"bulk item ID, dry run": {"items-bulk-update", "--dry-run", "--file", file(entry(`"`+key+`"`, "{}"))},
		"bulk body property":    {"items-bulk-update", "--file", file(entry("3", `{"`+key+`":"\ud800"}`))},
	}
	for name, command := range commands {
		for _, asJSON := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s json=%t", name, asJSON), func(t *testing.T) {
				t.Setenv("PLAKY115_API_KEY", key)
				args := append([]string{"--server-url", server.URL}, command...)
				if asJSON {
					args = append([]string{"--json"}, args...)
				}
				var stdout, stderr bytes.Buffer
				code := Run(args, &stdout, &stderr)
				if output := stdout.String() + stderr.String(); code != ExitError || strings.Contains(output, key) || !strings.Contains(output, "[REDACTED_PLAKY_API_KEY]") {
					t.Fatalf("exit %d, output %q", code, output)
				}
			})
		}
	}

	// A digits-only key is replaced where an ID or a number is the key, and an
	// ID that only contains its digits is printed as given.
	t.Run("digits-only key", func(t *testing.T) {
		const digits = "444477777"
		t.Setenv("PLAKY115_API_KEY", digits)
		path := file(`[` + strings.Trim(entry(digits, "5"), "[]") + `,` + strings.Trim(entry(`"9`+digits+`1"`, "5"), "[]") + `,` + strings.Trim(entry("-"+digits, "5"), "[]") + `,` + strings.Trim(entry(digits+".0", "5"), "[]") + `]`)
		var stdout, stderr bytes.Buffer
		code := Run([]string{"items-bulk-update", "--file", path}, &stdout, &stderr)
		var rows []struct {
			ItemID json.RawMessage `json:"itemId"`
		}
		if err := json.Unmarshal(stdout.Bytes(), &rows); err != nil || code != ExitError || len(rows) != 4 {
			t.Fatalf("exit %d, %v, report %q", code, err, &stdout)
		}
		for index, want := range []string{`"[REDACTED_PLAKY_API_KEY]"`, `"9` + digits + `1"`, "-" + digits, digits + ".0"} {
			if string(rows[index].ItemID) != want {
				t.Fatalf("row %d: itemId %s, want %s", index, rows[index].ItemID, want)
			}
		}
	})
	t.Run("the key of --api-key and of stdin", func(t *testing.T) {
		t.Setenv("PLAKY115_API_KEY", "")
		t.Setenv("PLAKY115_API_KEY_AUTH", "")
		export := []string{"--server-url", server.URL, "items-export", "--space-id", "1", "--board-id", "2", "--format", "csv", "--page-size", "1"}
		for name, args := range map[string][]string{"flag": append([]string{"--api-key", key}, export...), "stdin": append([]string{"--api-key-stdin"}, export...)} {
			root, printer, err := newRootCommand(nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			var stdout, stderr bytes.Buffer
			root.SetOut(&stdout)
			root.SetErr(&stderr)
			root.SetIn(strings.NewReader(key + "\n"))
			root.SetArgs(args)
			err = root.Execute()
			if text := printer(false).format(err); err == nil || strings.Contains(text, key) || !strings.Contains(text, "no column for") {
				t.Fatalf("%s: %q", name, text)
			}
		}
	})
}

// The configured key has no recognizable shape here, so only its exact value
// identifies it. It must not reach stdout, stderr or the JSON envelope from
// any of the three places a key is configured.
func TestConfiguredAPIKeyIsRedactedByExactValue(t *testing.T) {
	const key = "not-a-prefixed-fixture-value"
	server := reflectingServer(t)
	batch := filepath.Join(t.TempDir(), "batch.json")
	if err := os.WriteFile(batch, []byte(`[{"spaceId":1,"boardId":1,"itemId":2,"body":{}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	commands := map[string][]string{
		"read text":   {"raw", "get-space", "--space-id", "1"},
		"read json":   {"--json", "raw", "get-space", "--space-id", "1"},
		"write json":  {"--json", "raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "{}"},
		"bulk report": {"--json", "items-bulk-update", "--file", batch},
	}
	for source, configure := range map[string]func(t *testing.T, args []string) ([]string, *bytes.Buffer){
		"environment": func(t *testing.T, args []string) ([]string, *bytes.Buffer) {
			t.Setenv("PLAKY115_API_KEY", key)
			return args, nil
		},
		"fallback environment": func(t *testing.T, args []string) ([]string, *bytes.Buffer) {
			t.Setenv("PLAKY115_API_KEY_AUTH", key)
			return args, nil
		},
		"stdin": func(t *testing.T, args []string) ([]string, *bytes.Buffer) {
			return append([]string{"--api-key-stdin"}, args...), bytes.NewBufferString(key + "\n")
		},
		"flag": func(t *testing.T, args []string) ([]string, *bytes.Buffer) {
			return append([]string{"--api-key", key}, args...), nil
		},
		// net/http trims a header value, so the key is sent and reflected
		// without the padding it was configured with.
		"padded environment": func(t *testing.T, args []string) ([]string, *bytes.Buffer) {
			t.Setenv("PLAKY115_API_KEY", " \t"+key+" ")
			return args, nil
		},
	} {
		for name, command := range commands {
			t.Run(source+" "+name, func(t *testing.T) {
				t.Setenv("PLAKY115_API_KEY", "")
				t.Setenv("PLAKY115_API_KEY_AUTH", "")
				args, stdin := configure(t, append([]string{"--server-url", server.URL, "--max-retries", "0"}, command...))
				root, err := NewRootCommand()
				if err != nil {
					t.Fatal(err)
				}
				var stdout, stderr bytes.Buffer
				root.SetOut(&stdout)
				root.SetErr(&stderr)
				if stdin != nil {
					root.SetIn(stdin)
				}
				root.SetArgs(args)
				err = root.Execute()
				if err == nil {
					t.Fatalf("the reflected failure was not reported; stdout %s", &stdout)
				}
				PrintError(&stderr, err, strings.Contains(name, "json") || name == "bulk report")
				output := stdout.String() + stderr.String()
				if strings.Contains(output, key) {
					t.Fatalf("the configured key was printed:\n%s", output)
				}
				if !strings.Contains(output, "[REDACTED_PLAKY_API_KEY]") {
					t.Fatalf("the key was not replaced by the marker:\n%s", output)
				}
			})
		}
	}
}

// The --json envelope states the API's numeric code, its label and its
// violations as fields of their own for each of the three error bodies the API
// returns, and keeps every earlier key.
func TestErrorEnvelopeCarriesStructuredAPIErrorFields(t *testing.T) {
	const key = "not-a-prefixed-fixture-value"
	shaped := "pl" + "k_" + "ShapedFixture"
	many := strings.Repeat(`{"fieldName":"f","message":"m"},`, 150)
	for name, test := range map[string]struct {
		status int
		body   string
		want   map[string]any
	}{
		"domain": {
			status: 404,
			body:   `{"errorCode":4040,"errorLabel":"ITEM_NOT_FOUND","message":"Item not found","status":404}`,
			want:   map[string]any{"code": float64(4040), "label": "ITEM_NOT_FOUND"},
		},
		"validation": {
			status: 400,
			body:   `{"errorCode":4000,"errorLabel":"INVALID_ARGUMENT","violations":[{"fieldName":"title","message":"must not be blank"},{"fieldName":"color","message":"must match"}]}`,
			want: map[string]any{"code": float64(4000), "label": "INVALID_ARGUMENT", "violations": []any{
				map[string]any{"fieldName": "title", "message": "must not be blank"},
				map[string]any{"fieldName": "color", "message": "must match"},
			}},
		},
		"problem details": {
			status: 400,
			body:   `{"detail":"Failed to convert 'pageSize'","instance":"/v1/public/spaces","status":400,"title":"Bad Request"}`,
			want:   map[string]any{},
		},
		"redacted": {
			status: 400,
			// The second violation spells the key with a JSON escape, which
			// only the decoded string reveals. The message key still quotes
			// the body with that escaped spelling: only the spelling a JSON
			// encoder produces is matched in raw text.
			body: `{"errorCode":4000,"errorLabel":"BAD ` + key + `","violations":[{"fieldName":"` + shaped + `","message":"saw ` + key + `"},{"fieldName":"x","message":"saw not-a-prefixed-fixture-value"}]}`,
			want: map[string]any{"code": float64(4000), "label": "BAD [REDACTED_PLAKY_API_KEY]", "violations": []any{
				map[string]any{"fieldName": "[REDACTED_PLAKY_API_KEY]", "message": "saw [REDACTED_PLAKY_API_KEY]"},
				map[string]any{"fieldName": "x", "message": "saw [REDACTED_PLAKY_API_KEY]"},
			}},
		},
		"malformed members": {
			status: 400,
			body:   `{"errorCode":"4000","errorLabel":7,"violations":["text",5,null,{},{"fieldName":9,"message":"kept"},{"fieldName":"only"}]}`,
			want: map[string]any{"violations": []any{
				map[string]any{"fieldName": "", "message": "kept"},
				map[string]any{"fieldName": "only", "message": ""},
			}},
		},
		"non-integer code": {status: 400, body: `{"errorCode":1.5,"violations":{}}`, want: map[string]any{}},
		"oversized code":   {status: 400, body: `{"errorCode":9223372036854775808}`, want: map[string]any{}},
		"not an object":    {status: 500, body: `["errorCode",1]`, want: map[string]any{}},
		"not JSON":         {status: 502, body: `<html>errorCode</html>`, want: map[string]any{}},
		"control text":     {status: 400, body: `{"errorLabel":"A\nB"}`, want: map[string]any{"label": `A\u000AB`}},
		"bounded":          {status: 400, body: `{"violations":[` + many + `{"fieldName":"last","message":"m"}]}`},
	} {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("X-Request-ID", "req-1")
				w.Header().Set("Retry-After", "2")
				w.WriteHeader(test.status)
				_, _ = w.Write([]byte(test.body))
			}))
			defer server.Close()
			var stdout, stderr bytes.Buffer
			code := Run([]string{"--api-key", key, "--server-url", server.URL, "--max-retries", "0", "--json", "raw", "get-space", "--space-id", "1"}, &stdout, &stderr)
			_, envelopeText, _ := strings.Cut(stderr.String(), "\n")
			var envelope struct{ Error map[string]any }
			if err := json.Unmarshal([]byte(envelopeText), &envelope); err != nil {
				t.Fatalf("%v: %s", err, &stderr)
			}
			got := envelope.Error
			if code != ExitAPI || stdout.Len() != 0 || strings.Contains(stderr.String(), key) || strings.Contains(stderr.String(), shaped) {
				t.Fatalf("exit %d, stdout %q, stderr %s", code, &stdout, &stderr)
			}
			// Every key the envelope had before is still there with its meaning.
			if got["category"] != "api" || got["status"] != float64(test.status) || got["requestId"] != "req-1" || got["retryAfterMs"] != float64(2000) ||
				!strings.HasPrefix(got["message"].(string), "plaky API error (status=") {
				t.Fatalf("earlier envelope keys changed: %v", got)
			}
			if name == "bounded" {
				violations, _ := got["violations"].([]any)
				if len(violations) != plakysdk.MaxErrorViolations || strings.Contains(fmt.Sprint(violations), "last") {
					t.Fatalf("%d violations", len(violations))
				}
				return
			}
			for _, earlier := range []string{"category", "status", "requestId", "retryAfterMs", "message"} {
				delete(got, earlier)
			}
			if !reflect.DeepEqual(got, test.want) {
				t.Fatalf("structured fields = %v, want %v", got, test.want)
			}
		})
	}

	// A download-link failure states nothing from the response body.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"errorCode":4030,"errorLabel":"FORBIDDEN","violations":[{"fieldName":"f","message":"m"}]}`))
	}))
	defer server.Close()
	var stdout, stderr bytes.Buffer
	Run([]string{"--api-key", key, "--server-url", server.URL, "--json", "raw", "get-item-file-download", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-file-id", "4"}, &stdout, &stderr)
	for _, field := range []string{`"code"`, `"label"`, `"violations"`, "FORBIDDEN"} {
		if strings.Contains(stderr.String(), field) {
			t.Fatalf("a sensitive-output error stated %s: %s", field, &stderr)
		}
	}
}

// A key can also come back outside an error body: in a success body that does
// not decode, or in a response that is not HTTP at all.
func TestConfiguredAPIKeyIsRedactedFromEveryClientError(t *testing.T) {
	const key = "not-a-prefixed-fixture-value"
	undecodable := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(map[string]int{http.MethodGet: 200, http.MethodPost: 201}[r.Method])
		_, _ = w.Write([]byte(`{"id":1,"echo":` + key + `}`))
	}))
	defer undecodable.Close()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			_, _ = bufio.NewReader(conn).ReadString('\n')
			_, _ = conn.Write([]byte("BROKEN " + key + "\r\n\r\n"))
			_ = conn.Close()
		}
	}()

	for name, serverURL := range map[string]string{"undecodable success": undecodable.URL, "malformed response": "http://" + listener.Addr().String()} {
		for _, command := range [][]string{
			{"raw", "get-space", "--space-id", "1"},
			{"--json", "raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "{}"},
		} {
			t.Run(name+" "+command[len(command)-3], func(t *testing.T) {
				t.Setenv("PLAKY115_API_KEY", key)
				var stdout, stderr bytes.Buffer
				code := Run(append([]string{"--server-url", serverURL, "--max-retries", "0"}, command...), &stdout, &stderr)
				if output := stdout.String() + stderr.String(); code == 0 || strings.Contains(output, key) {
					t.Fatalf("exit %d:\n%s", code, output)
				}
			})
		}
	}
}

func TestCanceledStdinConsumers(t *testing.T) {
	for _, args := range [][]string{
		{"doctor", "--api-key-stdin"},
		{"raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "@-"},
		{"item-files-upload", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--file", "-", "--filename", "curated-upload.txt"},
		{"raw", "upload-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--file", "-", "--filename", "raw-upload.txt"},
	} {
		t.Run(args[len(args)-1], func(t *testing.T) {
			cmd, err := NewRootCommand()
			if err != nil {
				t.Fatal(err)
			}
			reader, writer := io.Pipe()
			defer reader.Close()
			defer writer.Close()
			cmd.SetIn(reader)
			cmd.SetArgs(args)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			result := make(chan error, 1)
			go func() { result <- cmd.ExecuteContext(ctx) }()
			started := make(chan error, 1)
			go func() { _, err := writer.Write([]byte("x")); started <- err }()
			select {
			case err := <-started:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(time.Second):
				t.Fatal("command did not start reading stdin")
			}
			cancel()
			select {
			case err := <-result:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("err = %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("command did not return while stdin was still open")
			}
		})
	}
}

func TestRunJSONEnvelopeSurvivesParseFailures(t *testing.T) {
	for _, args := range [][]string{
		{"--json", "nonsense"},
		{"raw", "list-spaces", "--bogus", "--json"},
		{"--json=true", "raw", "list-spaces", "--page", "x"},
	} {
		var stdout, stderr bytes.Buffer
		code := Run(args, &stdout, &stderr)
		var envelope struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(stderr.Bytes(), &envelope); code == 0 || err != nil || envelope.Error.Message == "" || stdout.Len() != 0 {
			t.Fatalf("%v: exit %d, decode %v, stdout %q, stderr %q", args, code, err, &stdout, &stderr)
		}
	}

	for _, args := range [][]string{{"nonsense"}, {"--json=false", "nonsense"}, {"nonsense", "--", "--json"}} {
		var stdout, stderr bytes.Buffer
		if code := Run(args, &stdout, &stderr); code == 0 || strings.Contains(stderr.String(), `"error"`) {
			t.Fatalf("%v: exit %d, stderr %q", args, code, &stderr)
		}
	}
}

func TestRunJSONEnvelopeCarriesExportContinuation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/items") {
			_, _ = w.Write([]byte(`{"data":[{"id":1},{"id":2}],"hasMore":true}`))
			return
		}
		_, _ = w.Write([]byte(`{"id":2,"fields":[]}`))
	}))
	defer server.Close()
	t.Setenv("PLAKY115_API_KEY", "from-env")

	for _, test := range []struct {
		args        []string
		page, index int
		message     string
	}{
		{[]string{"--max-items", "1"}, 1, 1, "items export truncated: max-items=1 max-bytes=16777216 next-page=1 next-index=1"},
		{[]string{"--max-items", "2"}, 2, 0, "items export truncated: max-items=2 max-bytes=16777216 next-page=2 next-index=0"},
		{[]string{"--format", "csv", "--max-bytes", "1", "--page", "3"}, 3, 0, "items export truncated: max-bytes=1 next-page=3 next-index=0"},
	} {
		var stdout, stderr bytes.Buffer
		args := append([]string{"--json", "--server-url", server.URL, "items-export", "--space-id", "1", "--board-id", "2"}, test.args...)
		code := Run(args, &stdout, &stderr)
		var envelope struct {
			Error struct {
				Category     string         `json:"category"`
				Message      string         `json:"message"`
				Continuation map[string]int `json:"continuation"`
			} `json:"error"`
		}
		if err := json.Unmarshal(stderr.Bytes(), &envelope); err != nil {
			t.Fatalf("%v: decode %v: %q", test.args, err, &stderr)
		}
		got := envelope.Error
		if code != 1 || got.Category != "truncated" || got.Message != test.message || got.Continuation["page"] != test.page || got.Continuation["index"] != test.index {
			t.Fatalf("%v: exit %d, envelope %q", test.args, code, &stderr)
		}
	}
}

func TestRunExitCodesSeparateLocalAPIAndUncertainWriteFailures(t *testing.T) {
	// The space ID selects the response: an HTTP status, a truncated JSON body
	// (200), or a connection closed without a response (599).
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch strings.Split(r.URL.Path, "/")[4] {
		case "404":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"missing"}`))
		case "500":
			w.WriteHeader(http.StatusInternalServerError)
		case "202":
			w.WriteHeader(http.StatusAccepted)
		case "200":
			if r.Method == http.MethodPost {
				w.WriteHeader(http.StatusCreated)
			}
			_, _ = w.Write([]byte(`{"id":`))
		case "599":
			conn, _, err := w.(http.Hijacker).Hijack()
			if err == nil {
				_ = conn.Close()
			}
		default:
			_, _ = w.Write([]byte(`{"id":3}`))
		}
	}))
	defer server.Close()
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	t.Setenv("PLAKY115_API_KEY", "from-env")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	bulk := filepath.Join(t.TempDir(), "bulk.json")
	if err := os.WriteFile(bulk, []byte(`[{"spaceId":1,"boardId":2,"itemId":3,"body":{}},{"spaceId":500,"boardId":2,"itemId":4,"body":{}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	invalidBulk := filepath.Join(t.TempDir(), "invalid.json")
	if err := os.WriteFile(invalidBulk, []byte(`[{"spaceId":1,"boardId":2,"itemId":"03","body":{}}]`), 0600); err != nil {
		t.Fatal(err)
	}

	yes, no := true, false
	get := func(space string) []string {
		return []string{"raw", "get-item", "--space-id", space, "--board-id", "2", "--item-id", "3"}
	}
	create := func(space string) []string {
		return []string{"raw", "create-item", "--space-id", space, "--board-id", "2", "--body", `{"title":"x"}`}
	}
	remove := func(space string) []string {
		return []string{"raw", "delete-item", "--space-id", space, "--board-id", "2", "--item-id", "3", "--confirm"}
	}
	for _, test := range []struct {
		name             string
		url              string
		args             []string
		code             int
		attempted        *bool
		mayHaveCommitted *bool
	}{
		{name: "success", args: get("1"), code: 0},
		{name: "dry run", args: []string{"comments-add", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--text", "x", "--dry-run"}, code: 0},
		{name: "unknown command", args: []string{"nonsense"}, code: 1},
		{name: "missing body", args: create("1")[:6], code: 1},
		{name: "invalid id", args: get("01"), code: 1},
		{name: "invalid bulk entry", args: []string{"items-bulk-update", "--file", invalidBulk}, code: 1, attempted: &no, mayHaveCommitted: &no},
		{name: "read rejected", args: get("404"), code: 3},
		{name: "read undecodable", args: get("200"), code: 3},
		{name: "read unreachable", url: closed.URL, args: get("1"), code: 3},
		{name: "write rejected", args: remove("404"), code: 3, attempted: &yes, mayHaveCommitted: &no},
		{name: "write server error", args: remove("500"), code: 4, attempted: &yes, mayHaveCommitted: &yes},
		{name: "write undocumented status", args: create("202"), code: 4, attempted: &yes, mayHaveCommitted: &yes},
		{name: "write connection lost", args: create("599"), code: 4, attempted: &yes, mayHaveCommitted: &yes},
		{name: "write undecodable result", args: create("200"), code: 4, attempted: &yes, mayHaveCommitted: &yes},
		{name: "write unreachable", url: closed.URL, args: create("1"), code: 4, attempted: &yes, mayHaveCommitted: &yes},
		{name: "bulk applied in part", args: []string{"items-bulk-update", "--file", bulk}, code: 4, attempted: &yes, mayHaveCommitted: &yes},
	} {
		t.Run(test.name, func(t *testing.T) {
			url := test.url
			if url == "" {
				url = server.URL
			}
			var stdout, stderr bytes.Buffer
			code := Run(append([]string{"--json", "--max-retries", "0", "--server-url", url}, test.args...), &stdout, &stderr)
			if code != test.code {
				t.Fatalf("exit %d, want %d; stderr %q", code, test.code, &stderr)
			}
			if code == 0 {
				return
			}
			var envelope struct {
				Error struct {
					Attempted        *bool `json:"attempted"`
					MayHaveCommitted *bool `json:"mayHaveCommitted"`
				} `json:"error"`
			}
			if err := json.Unmarshal(stderr.Bytes(), &envelope); err != nil {
				t.Fatalf("decode %v: %q", err, &stderr)
			}
			for field, pair := range map[string][2]*bool{
				"attempted":        {envelope.Error.Attempted, test.attempted},
				"mayHaveCommitted": {envelope.Error.MayHaveCommitted, test.mayHaveCommitted},
			} {
				got, want := pair[0], pair[1]
				if (got == nil) != (want == nil) || (got != nil && *got != *want) {
					t.Fatalf("%s mismatch in %q", field, &stderr)
				}
			}
		})
	}
}

// Every generated per-field response check: a read that fails one is a failed
// API exchange (3), and a write that fails one was already sent (4).
func TestRunExitStatusOfGeneratedResponseFieldChecks(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/items") {
			w.WriteHeader(http.StatusCreated)
		}
		_, _ = w.Write([]byte(`{"id":1,"boards":5,"fields":5,"groups":5,"reactions":5,"replies":5,"teams":5,"users":5,"members":5}`))
	}))
	defer server.Close()
	t.Setenv("PLAKY115_API_KEY", "from-env")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	item := []string{"--space-id", "1", "--board-id", "2", "--item-id", "3"}
	with := func(command string, flags ...string) []string {
		return append(append([]string{"raw", command}, item...), flags...)
	}
	for _, test := range []struct {
		args    []string
		code    int
		message string
	}{
		{[]string{"raw", "get-space", "--space-id", "1"}, ExitAPI, "getSpace: boards must be an array"},
		{[]string{"raw", "get-board", "--space-id", "1", "--board-id", "2"}, ExitAPI, "getBoard: fields must be an array"},
		{with("get-item"), ExitAPI, "getItem: fields must be an array"},
		{with("get-subscriptions"), ExitAPI, "getSubscriptions: teams must be an array"},
		{[]string{"raw", "get-team", "--team-id", "7"}, ExitAPI, "getTeam: members must be an array"},
		{[]string{"raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", `{"title":"x"}`}, ExitUncertainWrite, "createItem: fields must be an array"},
		{with("create-item-comment", "--body", `{"text":"x"}`), ExitUncertainWrite, "createItemComment: reactions must be an array"},
		{with("update-item-comment", "--item-comment-id", "4", "--body", `{"text":"x"}`), ExitUncertainWrite, "updateItemComment: reactions must be an array"},
		{with("update-item-fields", "--body", `{}`), ExitUncertainWrite, "updateItemFields: fields must be an array"},
		{with("update-item-field", "--item-field-key", "F1", "--body", `{"value":1}`), ExitUncertainWrite, "updateItemField: fields must be an array"},
		{with("move-item-to-group", "--body", `{"itemGroupId":5}`), ExitUncertainWrite, "moveItemToGroup: fields must be an array"},
	} {
		t.Run(test.args[1], func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := Run(append([]string{"--json", "--max-retries", "0", "--server-url", server.URL}, test.args...), &stdout, &stderr)
			var envelope struct {
				Error struct {
					Message          string `json:"message"`
					Attempted        *bool  `json:"attempted"`
					MayHaveCommitted *bool  `json:"mayHaveCommitted"`
				} `json:"error"`
			}
			if err := json.Unmarshal(stderr.Bytes(), &envelope); err != nil {
				t.Fatalf("decode %v: %q", err, &stderr)
			}
			sent := test.code == ExitUncertainWrite
			got := envelope.Error
			if code != test.code || got.Message != test.message || stdout.Len() != 0 ||
				(got.Attempted != nil) != sent || (got.MayHaveCommitted != nil) != sent || (sent && !(*got.Attempted && *got.MayHaveCommitted)) {
				t.Fatalf("exit %d, want %d; stdout %q, stderr %q", code, test.code, &stdout, &stderr)
			}
		})
	}
}

func TestRunRejectsUnknownRawSubcommand(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := Run([]string{"raw", "get-curent-user"}, &stdout, &stderr)
	if code == 0 || stdout.Len() != 0 || !strings.Contains(stderr.String(), `unknown command "get-curent-user" for "plaky115 raw"`) {
		t.Fatalf("exit %d, stdout %q, stderr %q", code, &stdout, &stderr)
	}

	stdout.Reset()
	stderr.Reset()
	if code := Run([]string{"raw"}, &stdout, &stderr); code != 0 || stderr.Len() != 0 || !strings.Contains(stdout.String(), "list-spaces") {
		t.Fatalf("bare raw: exit %d, stdout %q, stderr %q", code, &stdout, &stderr)
	}
}
