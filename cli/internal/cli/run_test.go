package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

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
