package cli

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/iotest"
	"time"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
)

type heldInput struct {
	reads    atomic.Int32
	released chan struct{}
}

func (h *heldInput) Read([]byte) (int, error) {
	h.reads.Add(1)
	<-h.released
	return 0, errors.New("released")
}

func TestNoErrorReadsStdinForASettledKeyOrAgainstTheFlag(t *testing.T) {
	const key = "fixture-key-abcdef01"
	for _, test := range []struct {
		name    string
		args    []string
		settled bool
		reads   int32
	}{
		{"a settled key", []string{"--api-key-stdin", "doctor"}, true, 0},
		{"the flag says no", []string{"doctor", "--api-key-stdin=false"}, false, 0},
		{"a value spelled like the flag", []string{"--user-agent", "--api-key-stdin", "--api-key-stdin=false", "doctor"}, false, 1},
		{"the flag behind an assigned no", []string{"--api-key-stdin=false", "--bogus", "--api-key-stdin"}, false, 1},
		{"an assigned no that was not parsed", []string{"--bogus", "--api-key-stdin=false"}, false, 0},
		{"no flag", []string{"doctor", key}, false, 0},
		{"a word that is no flag", []string{"api-key-stdin", "doctor"}, false, 0},
		{"the flag", []string{"--api-key-stdin", "doctor"}, false, 1},
		{"the flag that was not parsed", []string{"--bogus", "--api-key-stdin"}, false, 1},
		{"the assigned flag that was not parsed", []string{"--bogus", "--api-key-stdin=T"}, false, 1},
	} {
		root, _, err := newRootCommand(test.args, nil)
		if err != nil {
			t.Fatal(err)
		}
		keys := &keySource{root: root, args: test.args, settled: test.settled}
		input := &heldInput{released: make(chan struct{})}
		root.SetIn(input)
		_ = root.ParseFlags(test.args)
		started := time.Now()
		for range 2 {
			keys.all()
		}
		took, wait := time.Since(started), time.Duration(test.reads)*time.Second
		if reads := input.reads.Load(); reads != test.reads || took < wait || took > wait+2*time.Second {
			t.Errorf("%s: %d reads, want %d, in %s", test.name, reads, test.reads, took)
		}
		close(input.released)
	}
}

func TestOnlyAKeySettlesWhichKeyIsUsed(t *testing.T) {
	for key, settled := range map[string]bool{"": false, " ": false, "fixture-key-abcdef01": true} {
		root, _, err := newRootCommand(nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		keys := &keySource{root: root}
		if _, err := keys.client(plakysdk.ClientOptions{APIKey: key}); (err == nil) != settled || keys.settled != settled {
			t.Errorf("key %q: error %v, settled %v", key, err, keys.settled)
		}
	}
}

func TestALateKeyIsReadOnce(t *testing.T) {
	const key = "fixture-key-abcdef01"
	root, printer, err := newRootCommand([]string{"unknown-command", "--bogus", "--api-key-stdin"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	input := iotest.DataErrReader(strings.NewReader(key + "\n"))
	root.SetIn(input)
	for range 2 {
		if text := printer().format(errors.New("unknown-command about " + key)); text != "unknown-command about [REDACTED_PLAKY_API_KEY]" {
			t.Fatalf("printed %q", text)
		}
		root.SetIn(strings.NewReader("another\n"))
	}
}

func TestNoErrorWaitsForATerminal(t *testing.T) {
	terminal, err := os.OpenFile("/dev/ptmx", os.O_RDWR, 0)
	if err != nil {
		t.Skip("no terminal to open: ", err)
	}
	defer terminal.Close()
	args := []string{"unknown-command", "--api-key-stdin"}
	root, printer, err := newRootCommand(args, nil)
	if err != nil {
		t.Fatal(err)
	}
	root.SetIn(terminal)
	started := time.Now()
	if text := printer().format(errors.New("about unknown-command")); text != "about [REDACTED_PLAKY_API_KEY]" || time.Since(started) > lateStdinWait {
		t.Fatalf("printed %q in %s", text, time.Since(started))
	}
}

func TestABulkRowNamesItsItemUnlessTheItemIsAKeyTheRunWasGiven(t *testing.T) {
	const key, item, marker = "fixture-key-abcdef01", "31415926535", "[REDACTED_PLAKY_API_KEY]"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, `{"message":"fixture failure"}`)
	}))
	defer server.Close()
	file := filepath.Join(t.TempDir(), "updates.json")
	if err := os.WriteFile(file, []byte(`[{"spaceId":1,"boardId":2,"itemId":"`+item+`","body":{"title":"t"}}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name  string
		args  []string
		env   map[string]string
		stdin string
		want  string
	}{
		{name: "a user agent spelled like the assigned flag", args: []string{"--user-agent", "-api-key=" + item}, env: map[string]string{"PLAKY115_API_KEY": key}, want: item},
		{name: "a user agent spelled like the assigned stdin flag", args: []string{"--user-agent", "-api-key-stdin=" + item}, env: map[string]string{"PLAKY115_API_KEY": key}, want: item},
		{name: "the same behind the deprecated flag", args: []string{"--api-key", key, "--user-agent", "-api-key=" + item}, want: item},
		{name: "the same behind a key from stdin", args: []string{"--api-key-stdin", "--user-agent", "-api-key=" + item}, stdin: key + "\n", want: item},
		{name: "the deprecated flag", args: []string{"--api-key", item}, want: marker},
		{name: "the assigned deprecated flag", args: []string{"--api-key=" + item}, want: marker},
		{name: "the first of two deprecated flags", args: []string{"--api-key", item, "--api-key", key}, want: marker},
		{name: "the last of two deprecated flags", args: []string{"--api-key", key, "--api-key", item}, want: marker},
		{name: "the environment", env: map[string]string{"PLAKY115_API_KEY": item}, want: marker},
		{name: "the other environment variable", env: map[string]string{"PLAKY115_API_KEY": key, "PLAKY115_API_KEY_AUTH": item}, want: marker},
		{name: "stdin", args: []string{"--api-key-stdin"}, stdin: item + "\n", want: marker},
	} {
		t.Run(test.name, func(t *testing.T) {
			for _, name := range []string{"PLAKY115_API_KEY", "PLAKY115_API_KEY_AUTH", "PLAKY115_BASE_URL"} {
				t.Setenv(name, test.env[name])
			}
			args := append(append([]string{}, test.args...), "--server-url", server.URL, "items-bulk-update", "--file", file)
			root, _, err := newRootCommand(args, nil)
			if err != nil {
				t.Fatal(err)
			}
			var out strings.Builder
			root.SetArgs(args)
			root.SetIn(strings.NewReader(test.stdin))
			root.SetOut(&out)
			root.SetErr(io.Discard)
			_ = root.Execute()
			var rows []map[string]any
			if err := json.Unmarshal([]byte(out.String()), &rows); err != nil || len(rows) != 1 {
				t.Fatalf("report %q: %v", out.String(), err)
			}
			if rows[0]["itemId"] != test.want || rows[0]["attempted"] != true {
				t.Fatalf("itemId %v attempted %v, want %s", rows[0]["itemId"], rows[0]["attempted"], test.want)
			}
		})
	}
}
