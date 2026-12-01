package cli

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func runBulkInput(t *testing.T, input string) (int, string, []string, []string) {
	t.Helper()
	var sent []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := readAllBody(r)
		sent = append(sent, r.URL.Path+" "+string(body))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":1}`))
	}))
	defer server.Close()
	path := filepath.Join(t.TempDir(), "batch")
	if err := os.WriteFile(path, []byte(input), 0o600); err != nil {
		t.Fatal(err)
	}
	root, _, err := newRootCommand(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var stdout strings.Builder
	root.SetOut(&stdout)
	root.SetErr(&stdout)
	root.SetArgs([]string{"--server-url", server.URL, "items-bulk-update", "--file", path})
	t.Setenv("PLAKY115_API_KEY", "bulk-fixture-key")
	err = root.Execute()
	var rows []struct {
		ItemID any    `json:"itemId"`
		Status string `json:"status"`
	}
	report := []string{}
	if json.Unmarshal([]byte(stdout.String()), &rows) == nil {
		for _, row := range rows {
			id, _ := row.ItemID.(string)
			report = append(report, id+" "+row.Status)
		}
	}
	text := ""
	if err != nil {
		text = err.Error()
	}
	return exitCode(err, false), text, report, sent
}

func TestBulkInputIsAnArrayOrOneObjectPerLine(t *testing.T) {
	const first, second = `{"spaceId":"1","boardId":"2","itemId":"3","body":{"t-1":"a\nb"}}`, `{"itemId":9007199254740993,"body":{"n-1":1.10},"boardId":2,"spaceId":1}`
	wantSent := []string{`/v1/public/spaces/1/boards/2/items/3/fields {"t-1":"a\nb"}`, `/v1/public/spaces/1/boards/2/items/9007199254740993/fields {"n-1":1.10}`}
	wantReport := []string{"3 completed", "9007199254740993 completed"}
	for name, input := range map[string]string{
		"an array":                    "[" + first + "," + second + "]",
		"an array over several lines": "[\n" + first + ",\n" + second + "\n]\n",
		"lines":                       first + "\n" + second + "\n",
		"lines without a last break":  first + "\n" + second,
		"lines with CRLF":             first + "\r\n" + second + "\r\n",
		"lines between blank lines":   "\n  \r\n" + first + "\n\n\t" + second + "\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			code, text, report, sent := runBulkInput(t, input)
			if code != 0 || !slices.Equal(sent, wantSent) || !slices.Equal(report, wantReport) {
				t.Fatalf("exit %d, error %q, report %q, sent %q", code, text, report, sent)
			}
		})
	}
	for name, test := range map[string]struct{ input, want string }{
		"an object over several lines": {"{\n\"spaceId\":1}", "line 1 at $"},
		"a line that is no JSON":       {first + "\n\n" + "{oops}\n", "line 3 at $"},
		"a line cut in two":            {first + "\n" + second[:20] + "\n" + second[20:], "line 2 at $"},
		"two objects on one line":      {first + second + "\n", "line 1 at $: multiple JSON values"},
		"a duplicate property":         {first + "\n" + `{"itemId":1,"itemId":2}`, "line 2 at $"},
		"a text":                       {`"x"`, "bulk input must be a JSON array or one JSON object per line"},
		"nothing":                      {"", "at $"},
	} {
		t.Run(name, func(t *testing.T) {
			code, text, _, sent := runBulkInput(t, test.input)
			if code != ExitError || len(sent) != 0 || !strings.Contains(text, test.want) || strings.Contains(text, "--body") {
				t.Fatalf("exit %d, error %q, sent %q", code, text, sent)
			}
		})
	}
	code, _, report, sent := runBulkInput(t, first+"\n[]\n"+second+"\n")
	if code != ExitError || len(sent) != 0 || !slices.Equal(report, []string{"3 unattempted", " failed", "9007199254740993 unattempted"}) {
		t.Fatalf("an invalid entry: exit %d, report %q, sent %q", code, report, sent)
	}
}
