//go:build unix

package main

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// The test binary is the CLI when this variable is set, so that a signal, a
// closed pipe and stdin are those of a process of its own.
func TestMain(m *testing.M) {
	if os.Getenv("PLAKY115_TEST_MAIN") == "1" {
		main()
		return
	}
	os.Exit(m.Run())
}

func command(stdin string, env []string, args ...string) *exec.Cmd {
	cmd := exec.Command(os.Args[0], args...)
	cmd.Env = append([]string{"PLAKY115_TEST_MAIN=1", "PATH=" + os.Getenv("PATH")}, env...)
	cmd.Stdin = strings.NewReader(stdin)
	return cmd
}

func TestNoErrorPrintsAKeyTheRunWasGiven(t *testing.T) {
	const key, other = "fixture-key-abcdef01", "fixture-key-second-22"
	entry := filepath.Join(t.TempDir(), "entry.json")
	if err := os.WriteFile(entry, fmt.Appendf(nil, `[{"spaceId":"1","boardId":"1","itemId":%q,%q:1,"body":{}}]`, key, key), 0o600); err != nil {
		t.Fatal(err)
	}
	const digits = "123456789012345678901"
	number := filepath.Join(t.TempDir(), "number.json")
	if err := os.WriteFile(number, []byte(`[{"spaceId":"1","boardId":"1","itemId":`+digits+`,"body":{}}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	ready := filepath.Join(t.TempDir(), "ready.json")
	if err := os.WriteFile(ready, []byte(`[{"spaceId":"1","boardId":"1","itemId":"1","body":{}}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	fromEnv := []string{"PLAKY115_API_KEY=" + other}
	for _, test := range []struct {
		name, stdin string
		env, args   []string
	}{
		{"unknown command", "", nil, []string{"--api-key", key, key}},
		{"unknown command, assigned flag", "", nil, []string{"--api-key=" + key, key}},
		{"another key in the environment", "", fromEnv, []string{"--api-key", key, key}},
		{"the key of the environment beside a flag", "", []string{"PLAKY115_API_KEY=" + key}, []string{"--api-key", other, key}},
		{"the second environment key", "", []string{"PLAKY115_API_KEY=" + other, "PLAKY115_API_KEY_AUTH=" + key}, []string{key}},
		{"a flag given twice", "", nil, []string{"--api-key", key, "--api-key", other, key}},
		{"a flag refused before the key flag", "", nil, []string{"raw", "list-spaces", "--page", key, "--api-key", key}},
		{"a flag refused before the assigned key flag", "", nil, []string{"raw", "list-spaces", "--page", key, "--api-key=" + key}},
		{"a key on stdin and an unknown command", key + "\n", nil, []string{"--api-key-stdin", key}},
		{"a key on stdin and a flag refused before it", key, nil, []string{"raw", "list-spaces", "--page", key, "--api-key-stdin"}},
		{"a key on stdin and an invalid timeout", key, nil, []string{"--api-key-stdin", "--timeout", key, "raw", "list-spaces"}},
		{"a key on stdin and an invalid ID", key, nil, []string{"--api-key-stdin", "raw", "get-space", "--space-id", key}},
		{"a key on stdin and a refused report row", key, nil, []string{"--api-key-stdin", "items-bulk-update", "--file", entry}},
		{"a key on stdin and a client the report row says could not be set up", key, nil, []string{"--api-key-stdin", "--timeout", key, "items-bulk-update", "--file", ready}},
		{"a key made of digits and a report row holding that number", "", []string{"PLAKY115_API_KEY=" + digits}, []string{"items-bulk-update", "--file", number}},
		{"a refused key of two lines", key + "\nsecond\n", nil, []string{"doctor", "--api-key-stdin", "--max-retries", key}},
		{"the second line of a refused key", "first\r\n" + key + "\r\n", nil, []string{"doctor", "--api-key-stdin", "--max-retries", key}},
		{"a refused key behind a lone carriage return", "first\r" + key, nil, []string{"doctor", "--api-key-stdin", "--max-retries", key}},
		{"a refused padded key", " " + key + " \n", nil, []string{"doctor", "--api-key-stdin", "--max-retries", key}},
		{"a key assigned to the stdin flag", "", nil, []string{"doctor", "--api-key-stdin=" + key}},
		{"a key behind the stdin flag", "", nil, []string{"doctor", "--api-key-stdin", key}},
		{"a key behind the stdin flag beside one on stdin", other, nil, []string{"doctor", "--api-key-stdin", key}},
		{"a key behind one dash", "", nil, []string{"doctor", "-api-key=" + key}},
		{"a key Go quotes otherwise than JSON", "", nil, []string{"doctor", "--api-key", key + "\x7f\u00ad\u2028", "--max-retries", key + "\x7f\u00ad\u2028"}},
		{"a key on stdin the flag says twice", key, nil, []string{"doctor", "--api-key-stdin=false", "--api-key-stdin=1", "--max-retries", key}},
		{"a key on stdin behind the flag that said no", key, nil, []string{"doctor", "--api-key-stdin=false", "--max-retries", key, "--api-key-stdin"}},
		{"a key on stdin among more than is read", key + "\n" + strings.Repeat("x", 9000), nil, []string{"doctor", "--api-key-stdin", "--max-retries", key}},
		{"no key on stdin", "", nil, []string{"doctor", "--api-key-stdin", "--max-retries", key}},
		{"no key on stdin and a file", "", nil, []string{"raw", "create-item", "--space-id", "1", "--board-id", "1", "--body", "@" + key, "--api-key-stdin"}},
		{"a key behind an empty assigned flag", "", nil, []string{"doctor", "--api-key=", key}},
		{"a key as a duration", "", nil, []string{"doctor", "--api-key", key + "é", "--timeout", key + "é"}},
		{"a key in the environment and a refused report row", "", []string{"PLAKY115_API_KEY=" + key}, []string{"items-bulk-update", "--file", entry}},
	} {
		for _, flags := range [][]string{nil, {"--json"}} {
			var stdout, stderr bytes.Buffer
			cmd := command(test.stdin, test.env, append(flags, test.args...)...)
			cmd.Stdout, cmd.Stderr = &stdout, &stderr
			err := cmd.Run()
			printed := stdout.String() + stderr.String()
			if code := cmd.ProcessState.ExitCode(); err == nil || code != 1 || strings.Contains(printed, key) || strings.Contains(printed, digits) || !strings.Contains(printed, "REDACTED") {
				t.Errorf("%s %v: exit %d, printed %s", test.name, flags, code, printed)
			}
		}
	}
}

// A pipe that its writer holds open withholds neither the outcome of a write nor
// an error, and a key that did not arrive is not printed.
func TestAHeldStdinWithholdsNothing(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = fmt.Fprintf(w, `{"message":"about %s"}`, r.Header.Get("User-Agent")+r.Header.Get("Idempotency-Key"))
	}))
	defer server.Close()
	const key, argument, item = "fixture-key-abcdef01", "fixture-argument-1", "31415926535"
	file := filepath.Join(t.TempDir(), "updates.json")
	if err := os.WriteFile(file, fmt.Appendf(nil, `[{"spaceId":"1","boardId":"1","itemId":%q,"body":{"a":1}}]`, item), 0o600); err != nil {
		t.Fatal(err)
	}
	bulk := []string{"--server-url", server.URL, "items-bulk-update", "--file", file}
	read := []string{"--server-url", server.URL, "raw", "get-item", "--space-id", "1", "--board-id", "1", "--item-id", "1"}
	write := []string{"--server-url", server.URL, "raw", "create-item", "--space-id", "1", "--board-id", "1", "--body", `{"title":"t","groupId":3}`}
	for _, test := range []struct {
		name  string
		code  int
		print string
		args  []string
	}{
		{"a write", 4, "503", write},
		{"a write that says it has no key on stdin", 4, "503", append([]string{"--api-key-stdin=false"}, write...)},
		{"a write whose arguments may say it has a key on stdin", 4, argument, append([]string{"--user-agent", "-api-key-stdin"}, append(write, "--idempotency-key", argument)...)},
		{"the same write as JSON", 4, argument, append([]string{"--json", "--user-agent", "-api-key-stdin"}, append(write, "--idempotency-key", argument)...)},
		{"a read whose arguments may say it has a key on stdin", 3, argument, append([]string{"--api-key-stdin", "--api-key-stdin=false", "--user-agent", argument, "--max-retries", "0"}, read...)},
		{"a report row of a write whose arguments may say it has a key on stdin", 4, `"itemId": "` + item + `"`, append([]string{"--api-key-stdin", "--api-key-stdin=false", "--user-agent", item}, bulk...)},
		{"the detail of that row", 4, `about ` + item, append([]string{"--api-key-stdin", "--api-key-stdin=false", "--user-agent", item}, bulk...)},
		{"an unknown command", 1, `unknown command "REDACTED" for "plaky115"`, []string{key, "--api-key-stdin"}},
		{"an unknown flag", 1, "unknown flag: --bogus", []string{"doctor", "--bogus", "--api-key-stdin"}},
		{"an unknown flag value", 1, `"REDACTED" for "--page"`, []string{"raw", "list-spaces", "--page=" + key, "--api-key-stdin"}},
		{"an unknown subcommand", 1, `unknown command "REDACTED" for "plaky115 raw list-spaces"`, []string{"raw", "list-spaces", key, "--api-key-stdin"}},
		{"a command behind the flag", 1, `for "plaky115 items-export"`, []string{"--api-key-stdin", "items-export", "zz"}},
		{"both key flags", 1, "cannot be used together", []string{"doctor", "--api-key", "fixture-key-other-11", "--api-key-stdin"}},
	} {
		reader, writer, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		// A command that sent a request has its key, and leaves stdin to whoever reads it next.
		const unread = "for another reader"
		if test.code != 1 {
			_, _ = writer.WriteString(unread)
		}
		var printed bytes.Buffer
		cmd := command("", []string{"PLAKY115_API_KEY=fixture-key-second-22"}, test.args...)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = reader, &printed, &printed
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		stuck := time.AfterFunc(20*time.Second, func() { _ = cmd.Process.Kill() })
		_ = cmd.Wait()
		stuck.Stop()
		_ = writer.Close()
		left, _ := io.ReadAll(reader)
		_ = reader.Close()
		if test.code != 1 && string(left) != unread {
			t.Errorf("%s: stdin holds %q afterwards", test.name, left)
		}
		got := strings.ReplaceAll(printed.String(), "[REDACTED_PLAKY_API_KEY]", "REDACTED")
		if code := cmd.ProcessState.ExitCode(); code != test.code || !strings.Contains(got, test.print) || strings.Contains(got, key) {
			t.Errorf("%s: exit %d, printed %q", test.name, code, got)
		}
	}
}

// A reader that closes stdout does not cost the caller the outcome of a write.
func TestAClosedStdoutLeavesTheOutcomeOfAWrite(t *testing.T) {
	var writes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet:
			_, _ = io.WriteString(w, `{"data":[],"hasMore":false}`)
			return
		case strings.HasSuffix(r.URL.Path, "/items/9/fields"):
			w.WriteHeader(http.StatusBadRequest)
		case r.Method == http.MethodPost:
			w.WriteHeader(http.StatusCreated)
		}
		writes.Add(1)
		_, _ = io.WriteString(w, `{"id":3}`)
	}))
	defer server.Close()
	entries := func(ids ...string) string {
		file := filepath.Join(t.TempDir(), "entries.json")
		var rows []string
		for _, id := range ids {
			rows = append(rows, fmt.Sprintf(`{"spaceId":"1","boardId":"1","itemId":%q,"body":{}}`, id))
		}
		if err := os.WriteFile(file, []byte("["+strings.Join(rows, ",")+"]"), 0o600); err != nil {
			t.Fatal(err)
		}
		return file
	}
	for _, test := range []struct {
		name         string
		code, writes int
		stderr       string
		args         []string
	}{
		{"completed batch", 4, 2, `"mayHaveCommitted":true`, []string{"items-bulk-update", "--file", entries("1", "2")}},
		{"rejected batch", 3, 1, `"mayHaveCommitted":false`, []string{"items-bulk-update", "--file", entries("9")}},
		{"refused batch", 1, 0, `"attempted":false`, []string{"items-bulk-update", "--file", entries("x")}},
		{"single write", 4, 1, `"mayHaveCommitted":true`, []string{"items-create-simple", "--space-id", "1", "--board-id", "1", "--title", "t"}},
		{"read", 141, 0, "", []string{"raw", "list-spaces"}},
		{"help", 141, 0, "", []string{"--help"}},
		{"help of a command", 141, 0, "", []string{"raw", "create-item", "--help"}},
		{"dry run", 141, 0, "", []string{"items-create-simple", "--space-id", "1", "--board-id", "1", "--title", "t", "--dry-run"}},
	} {
		writes.Store(0)
		reader, writer, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		_ = reader.Close()
		var stderr bytes.Buffer
		cmd := command("", []string{"PLAKY115_API_KEY=fixture-key-abcdef01"}, append([]string{"--json", "--server-url", server.URL}, test.args...)...)
		cmd.Stdout, cmd.Stderr = writer, &stderr
		_ = cmd.Run()
		_ = writer.Close()
		got := stderr.String()
		if code := cmd.ProcessState.ExitCode(); code != test.code || int(writes.Load()) != test.writes || !strings.Contains(got, test.stderr) || (test.stderr == "") != (got == "") {
			t.Errorf("%s: exit %d, %d writes, stderr %q", test.name, code, writes.Load(), got)
		}
	}
}
