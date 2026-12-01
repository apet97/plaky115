package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type cancelOnClose struct {
	io.Reader
	cancel context.CancelFunc
}

func (b cancelOnClose) Close() error { b.cancel(); return nil }

func TestBulkUpdateOutcomeDecidesTheExitStatusAndTheEnvelope(t *testing.T) {
	for _, test := range []struct {
		name     string
		entries  []string
		dryRun   bool
		noKey    bool
		code     int
		statuses []string
		calls    int
	}{
		{name: "every entry completed", entries: []string{"200", "200"}, code: 0, statuses: []string{"completed", "completed"}, calls: 2},
		{name: "a dry run", entries: []string{"200", "200"}, dryRun: true, code: 0, statuses: []string{"dry-run", "dry-run"}},
		{name: "an invalid entry: nothing is sent", entries: []string{"200", "invalid", "200"}, code: ExitError, statuses: []string{"unattempted", "failed", "unattempted"}},
		{name: "an invalid entry in a dry run", entries: []string{"200", "invalid"}, dryRun: true, code: ExitError, statuses: []string{"unattempted", "failed"}},
		{name: "no API key: nothing is sent", entries: []string{"200", "200"}, noKey: true, code: ExitError, statuses: []string{"failed", "failed"}},
		{name: "every entry rejected", entries: []string{"400", "401", "404"}, code: ExitAPI, statuses: []string{"failed", "failed", "failed"}, calls: 3},
		{name: "one entry rejected, the others completed", entries: []string{"200", "400", "200"}, code: ExitAPI, statuses: []string{"completed", "failed", "completed"}, calls: 3},
		{name: "one entry answered 500, the others completed", entries: []string{"200", "500", "200"}, code: ExitUncertainWrite, statuses: []string{"completed", "ambiguous", "completed"}, calls: 3},
		{name: "a closed connection", entries: []string{"200", "closed", "200"}, code: ExitUncertainWrite, statuses: []string{"completed", "ambiguous", "completed"}, calls: 3},
		{name: "408, 429 and an undocumented 2xx", entries: []string{"408", "429", "202"}, code: ExitUncertainWrite, statuses: []string{"ambiguous", "ambiguous", "ambiguous"}, calls: 3},
		{name: "a rejected and an unconfirmed entry", entries: []string{"400", "500"}, code: ExitUncertainWrite, statuses: []string{"failed", "ambiguous"}, calls: 2},
		{name: "every entry answered 500", entries: []string{"500", "500"}, code: ExitUncertainWrite, statuses: []string{"ambiguous", "ambiguous"}, calls: 2},
		{name: "cancelled between entries", entries: []string{"200", "cancel", "200", "200"}, code: ExitError, statuses: []string{"completed", "completed", "unattempted", "unattempted"}, calls: 2},
		{name: "cancelled after a rejection", entries: []string{"400", "cancel", "200"}, code: ExitAPI, statuses: []string{"failed", "completed", "unattempted"}, calls: 2},
	} {
		for _, asJSON := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s json=%t", test.name, asJSON), func(t *testing.T) {
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				calls := 0
				useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
					calls++
					segments := strings.Split(r.URL.Path, "/")
					index, _ := strconv.Atoi(segments[len(segments)-2])
					switch answer := test.entries[index-1]; answer {
					case "closed":
						return nil, io.ErrUnexpectedEOF
					case "cancel":
						return &http.Response{StatusCode: 200, Header: make(http.Header), Body: cancelOnClose{strings.NewReader("{}"), cancel}}, nil
					default:
						status, _ := strconv.Atoi(answer)
						return workflowResponse(status, "{}"), nil
					}
				})
				if test.noKey {
					t.Setenv("PLAKY115_API_KEY", "")
					t.Setenv("PLAKY115_API_KEY_AUTH", "")
				}
				batch := make([]string, len(test.entries))
				for index, answer := range test.entries {
					id := strconv.Itoa(index + 1)
					if answer == "invalid" {
						id = `"0` + id + `"`
					}
					batch[index] = `{"spaceId":1,"boardId":2,"itemId":` + id + `,"body":{}}`
				}
				path := filepath.Join(t.TempDir(), "batch.json")
				if err := os.WriteFile(path, []byte("["+strings.Join(batch, ",")+"]"), 0600); err != nil {
					t.Fatal(err)
				}
				args := []string{"items-bulk-update", "--file", path}
				if test.dryRun {
					args = append(args, "--dry-run")
				}
				if asJSON {
					args = append([]string{"--json"}, args...)
				}
				var stdout, stderr bytes.Buffer
				code := RunContext(ctx, args, &stdout, &stderr)

				var rows []struct {
					Status                      string
					Attempted, MayHaveCommitted *bool
				}
				if err := json.Unmarshal(stdout.Bytes(), &rows); err != nil {
					t.Fatalf("report %q: %v", &stdout, err)
				}
				statuses := make([]string, len(rows))
				incomplete, attempted, unconfirmed := 0, false, false
				for index, row := range rows {
					statuses[index] = row.Status
					if row.Attempted == nil || row.MayHaveCommitted == nil {
						t.Fatalf("row %d states no attempted or mayHaveCommitted: %s", index, &stdout)
					}
					if row.Status != "completed" && row.Status != "dry-run" {
						incomplete++
					}
					attempted = attempted || *row.Attempted
					unconfirmed = unconfirmed || *row.MayHaveCommitted
					if *row.MayHaveCommitted != (row.Status == "ambiguous") {
						t.Fatalf("row %d: mayHaveCommitted disagrees with status %s", index, row.Status)
					}
				}
				if code != test.code || calls != test.calls || strings.Join(statuses, ",") != strings.Join(test.statuses, ",") {
					t.Fatalf("exit %d (want %d), %d request(s) (want %d), statuses %v (want %v), stderr %q", code, test.code, calls, test.calls, statuses, test.statuses, &stderr)
				}

				want := ""
				if incomplete > 0 {
					message := fmt.Sprintf("bulk update: %d of %d entries incomplete", incomplete, len(rows))
					want = message + "\n"
					if asJSON {
						want = fmt.Sprintf(`{"error":{"attempted":%t,"category":"partial","incomplete":%d,"mayHaveCommitted":%t,"message":%q,"total":%d}}`+"\n",
							attempted, incomplete, unconfirmed, message, len(rows))
					}
				}
				if stderr.String() != want {
					t.Fatalf("stderr %q, want %q", &stderr, want)
				}
			})
		}
	}
}

func TestAnEntryThatIsCancelledWhileItWaitsForItsTurnIsUnattempted(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	calls := 0
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) {
		calls++
		time.AfterFunc(20*time.Millisecond, cancel)
		return workflowResponse(200, "{}"), nil
	})
	path := filepath.Join(t.TempDir(), "batch.json")
	entry := `{"spaceId":1,"boardId":2,"itemId":3,"body":{}}`
	if err := os.WriteFile(path, []byte("["+entry+","+entry+","+entry+"]"), 0600); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	started := time.Now()
	code := RunContext(ctx, []string{"--requests-per-minute", "1", "items-bulk-update", "--file", path}, &stdout, &stderr)
	var rows []map[string]any
	if err := json.Unmarshal(stdout.Bytes(), &rows); err != nil {
		t.Fatalf("report %q: %v", &stdout, err)
	}
	for index, want := range []string{"completed", "unattempted", "unattempted"} {
		if rows[index]["status"] != want || rows[index]["attempted"] != (index == 0) || rows[index]["mayHaveCommitted"] != false {
			t.Fatalf("row %d of %s", index, &stdout)
		}
	}
	if code != ExitError || calls != 1 || time.Since(started) > 30*time.Second {
		t.Fatalf("exit %d, %d request(s), after %v", code, calls, time.Since(started))
	}
}

func TestBulkUpdateWhoseReportCannotBeWrittenStillReportsItsOutcome(t *testing.T) {
	for name, test := range map[string]struct {
		statuses             []int
		dryRun               bool
		code                 int
		attempted, committed bool
	}{
		"every entry completed":         {statuses: []int{200, 200}, code: ExitUncertainWrite, attempted: true, committed: true},
		"every entry rejected":          {statuses: []int{400, 404}, code: ExitAPI, attempted: true},
		"one completed, one rejected":   {statuses: []int{200, 400}, code: ExitUncertainWrite, attempted: true, committed: true},
		"one ambiguous, one rejected":   {statuses: []int{500, 400}, code: ExitUncertainWrite, attempted: true, committed: true},
		"a dry run, so nothing is sent": {statuses: []int{200, 200}, dryRun: true, code: ExitError},
	} {
		t.Run(name, func(t *testing.T) {
			calls := 0
			useWorkflowTransport(t, func(*http.Request) (*http.Response, error) {
				calls++
				return workflowResponse(test.statuses[calls-1], "{}"), nil
			})
			path := filepath.Join(t.TempDir(), "batch.json")
			if err := os.WriteFile(path, []byte(`[{"spaceId":1,"boardId":2,"itemId":3,"body":{}},{"spaceId":1,"boardId":2,"itemId":4,"body":{}}]`), 0600); err != nil {
				t.Fatal(err)
			}
			args := []string{"--json", "items-bulk-update", "--file", path}
			if test.dryRun {
				args = append(args, "--dry-run")
			}
			stdout, writer := io.Pipe()
			_ = stdout.CloseWithError(errors.New("report sink failed"))
			var stderr bytes.Buffer
			code := Run(args, writer, &stderr)
			var envelope struct {
				Error struct {
					Message, Category           string
					Attempted, MayHaveCommitted bool
				}
			}
			if err := json.Unmarshal(stderr.Bytes(), &envelope); err != nil {
				t.Fatalf("stderr %q: %v", &stderr, err)
			}
			got := envelope.Error
			if code != test.code || got.Attempted != test.attempted || got.MayHaveCommitted != test.committed || !strings.Contains(got.Message, "report sink failed") || (got.Category == "partial") == test.dryRun {
				t.Fatalf("exit %d, stderr %q", code, &stderr)
			}
			if wantCalls := len(test.statuses); test.dryRun != (calls == 0) || !test.dryRun && calls != wantCalls {
				t.Fatalf("%d request(s)", calls)
			}
		})
	}
}

func TestBulkReportPrintsAnInvalidItemIDAsGiven(t *testing.T) {
	keyShaped := "plk_" + "fixtureABC"
	path := filepath.Join(t.TempDir(), "batch.json")
	batch := `[
		{"spaceId":1,"boardId":2,"itemId":7,"body":{}},
		{"spaceId":1,"boardId":2,"itemId":"8","body":{}},
		{"spaceId":1,"boardId":2,"itemId":"03","body":{}},
		{"spaceId":1,"boardId":2,"itemId":-1,"body":{}},
		{"spaceId":1,"boardId":2,"itemId":1.50,"body":{}},
		{"spaceId":1,"boardId":2,"itemId":9223372036854775808,"body":{}},
		{"spaceId":1,"boardId":2,"itemId":"abc","body":{}},
		{"spaceId":1,"boardId":2,"itemId":"","body":{}},
		{"spaceId":1,"boardId":2,"itemId":null,"body":{}},
		{"spaceId":1,"boardId":2,"itemId":true,"body":{}},
		{"spaceId":1,"boardId":2,"itemId":[1,"x"],"body":{}},
		{"spaceId":1,"boardId":2,"itemId":{"id":1},"body":{}},
		{"spaceId":1,"boardId":2,"itemId":"` + keyShaped + `","body":{}},
		{"spaceId":1,"boardId":2,"body":{}},
		5
	]`
	if err := os.WriteFile(path, []byte(batch), 0600); err != nil {
		t.Fatal(err)
	}
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) {
		t.Fatal("a batch with an invalid entry reached HTTP")
		return nil, nil
	})
	var stdout, stderr bytes.Buffer
	code := Run([]string{"items-bulk-update", "--file", path}, &stdout, &stderr)
	var rows []struct {
		ItemID json.RawMessage `json:"itemId"`
		Status string
	}
	if err := json.Unmarshal(stdout.Bytes(), &rows); err != nil {
		t.Fatalf("report %q: %v", &stdout, err)
	}
	want := []string{
		`"7"`, `"8"`, `"03"`, `-1`, `1.50`, `9223372036854775808`, `"abc"`, `""`, `null`, `true`,
		`"[1,\"x\"]"`, `"{\"id\":1}"`, `"[REDACTED_PLAKY_API_KEY]"`, `null`, `null`,
	}
	if code != ExitError || len(rows) != len(want) || strings.Contains(stdout.String(), keyShaped) {
		t.Fatalf("exit %d, report %s", code, &stdout)
	}
	for index, row := range rows {
		if string(row.ItemID) != want[index] || (index < 2) != (row.Status == "unattempted") {
			t.Fatalf("row %d = itemId %s, status %s; want itemId %s", index, row.ItemID, row.Status, want[index])
		}
	}
}

func TestBulkUpdateRefusesAnEntryPropertyItDoesNotKnow(t *testing.T) {
	calls := 0
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) { calls++; return nil, io.ErrUnexpectedEOF })
	t.Setenv("PLAKY115_API_KEY", "fixture-key-abcdef01")
	file := filepath.Join(t.TempDir(), "entries.json")
	entry := `{"spaceId":"1","boardId":"1","itemId":"1","body":{}`
	if err := os.WriteFile(file, []byte("["+entry+`},`+entry+`,"idempotencyKey":"k","extra":5}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, flags := range [][]string{nil, {"--dry-run"}} {
		var stdout, stderr bytes.Buffer
		code := Run(append([]string{"items-bulk-update", "--file", file}, flags...), &stdout, &stderr)
		want := "bulk update /1/extra: unknown property; bulk update /1/idempotencyKey: unknown property"
		if code != ExitError || calls != 0 || !strings.Contains(stdout.String(), want) {
			t.Errorf("%v: exit %d, %d calls, %s", flags, code, calls, stdout.String())
		}
	}
}
