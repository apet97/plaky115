package cli

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	apiKeyWarningText = "warning: --api-key exposes credentials through argv; prefer PLAKY115_API_KEY or --api-key-stdin\n"
	apiKeyWarningJSON = `{"warning":{"category":"deprecated","flag":"--api-key","message":"--api-key exposes credentials through argv; prefer PLAKY115_API_KEY or --api-key-stdin"}}` + "\n"
)

// Under --json every line on stderr is one JSON object: the deprecation
// warning for --api-key is an object with the single key "warning", printed
// before the result, and an error is an object with the single key "error".
func TestEveryStderrLineUnderJSONIsOneJSONObject(t *testing.T) {
	batch := filepath.Join(t.TempDir(), "batch.json")
	if err := os.WriteFile(batch, []byte(`[{"spaceId":1,"boardId":2,"itemId":3,"body":{}}]`), 0600); err != nil {
		t.Fatal(err)
	}
	item := []string{"--space-id", "1", "--board-id", "2", "--item-id", "3"}
	for _, test := range []struct {
		name   string
		status int
		args   []string
		code   int
		keys   []string
	}{
		{name: "a read that succeeds", status: 200, args: []string{"raw", "get-current-user"}, keys: []string{"warning"}},
		{name: "doctor", status: 200, args: []string{"doctor"}, keys: []string{"warning"}},
		{name: "a read answered 500", status: 500, args: []string{"--max-retries", "0", "raw", "get-current-user"}, code: ExitAPI, keys: []string{"warning", "error"}},
		{name: "a write answered 500", status: 500, args: append([]string{"raw", "delete-item", "--confirm"}, item...), code: ExitUncertainWrite, keys: []string{"warning", "error"}},
		{name: "a write answered 400", status: 400, args: append([]string{"raw", "delete-item", "--confirm"}, item...), code: ExitAPI, keys: []string{"warning", "error"}},
		{name: "a bulk update left incomplete", status: 500, args: []string{"items-bulk-update", "--file", batch}, code: ExitUncertainWrite, keys: []string{"warning", "error"}},
		{name: "an export that succeeds", status: 200, args: []string{"items-export", "--space-id", "1", "--board-id", "2", "--format", "csv"}, keys: []string{"warning"}},
		{name: "a failure before the key is read", status: 200, args: []string{"raw", "get-item", "--space-id", "x"}, code: ExitError, keys: []string{"error"}},
		{name: "an unknown flag", status: 200, args: []string{"raw", "get-current-user", "--nope"}, code: ExitError, keys: []string{"error"}},
		{name: "both key flags", status: 200, args: []string{"--api-key-stdin", "raw", "get-current-user"}, code: ExitError, keys: []string{"error"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
				body := "{}"
				if test.status == 200 && strings.HasSuffix(r.URL.Path, "/items") {
					body = `{"data":[],"hasMore":false}`
				}
				return workflowResponse(test.status, body), nil
			})
			var stdout, stderr bytes.Buffer
			code := Run(append([]string{"--json", "--api-key", "ci-stub"}, test.args...), &stdout, &stderr)
			text := stderr.String()
			if code != test.code || !strings.HasSuffix(text, "\n") {
				t.Fatalf("exit %d (want %d), stderr %q", code, test.code, text)
			}
			lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")
			if len(lines) != len(test.keys) {
				t.Fatalf("stderr has %d line(s), want %d: %q", len(lines), len(test.keys), text)
			}
			for index, line := range lines {
				var object map[string]json.RawMessage
				if err := json.Unmarshal([]byte(line), &object); err != nil || len(object) != 1 || object[test.keys[index]] == nil {
					t.Fatalf("stderr line %d is not one JSON object with the key %q: %q", index+1, test.keys[index], line)
				}
			}
			if test.keys[0] == "warning" && lines[0]+"\n" != apiKeyWarningJSON {
				t.Fatalf("warning = %q, want %q", lines[0], apiKeyWarningJSON)
			}
		})
	}
}

// Without --json the warning stays the text line it was.
func TestTheAPIKeyWarningIsATextLineWithoutJSON(t *testing.T) {
	for _, args := range [][]string{{"--api-key", "ci-stub", "doctor"}, {"--json=false", "--api-key", "ci-stub", "doctor"}} {
		useWorkflowTransport(t, func(*http.Request) (*http.Response, error) { return workflowResponse(200, "{}"), nil })
		var stdout, stderr bytes.Buffer
		if code := Run(args, &stdout, &stderr); code != 0 || stderr.String() != apiKeyWarningText {
			t.Fatalf("%v: exit %d, stderr %q", args, code, &stderr)
		}
	}
}
