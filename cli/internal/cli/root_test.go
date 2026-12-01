package cli

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

func executeRoot(t *testing.T, args ...string) (string, error) {
	t.Helper()
	return executeRootWithInput(t, nil, args...)
}

func executeRootWithInput(t *testing.T, input *bytes.Buffer, args ...string) (string, error) {
	t.Helper()
	stdout, stderr, err := executeRootStreams(t, input, args...)
	if stdout != "" {
		return stdout, err
	}
	return stderr, err
}

func executeRootStreams(t *testing.T, input *bytes.Buffer, args ...string) (string, string, error) {
	t.Helper()
	cmd, err := NewRootCommand()
	if err != nil {
		t.Fatalf("NewRootCommand() error = %v", err)
	}
	var stdout, stderr bytes.Buffer
	cmd.SetOut(&stdout)
	cmd.SetErr(&stderr)
	if input != nil {
		cmd.SetIn(input)
	}
	cmd.SetArgs(args)
	err = cmd.Execute()
	return stdout.String(), stderr.String(), err
}

func TestDoctorUsesPersistentFlagsAtExecutionTime(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	out, warning, err := executeRootStreams(t, nil, "--api-key", "from-flag", "--server-url", "https://plaky.test", "doctor")
	if err != nil {
		t.Fatalf("doctor returned error: %v", err)
	}

	if !strings.Contains(out, "serverURL        : https://plaky.test") {
		t.Fatalf("doctor did not use --server-url, output:\n%s", out)
	}
	if !strings.Contains(out, "apiKeyConfigured : yes") {
		t.Fatalf("doctor did not use --api-key, output:\n%s", out)
	}
	if !strings.Contains(warning, "warning: --api-key exposes credentials through argv") {
		t.Fatalf("deprecated --api-key warning missing, stderr:\n%s", warning)
	}
}

func TestDoctorReadsAPIKeyFromStdinWithoutEchoingIt(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")
	out, err := executeRootWithInput(t, bytes.NewBufferString("stdin-secret\n"), "--api-key-stdin", "doctor")
	if err != nil {
		t.Fatalf("doctor returned error: %v", err)
	}
	if !strings.Contains(out, "apiKeyConfigured : yes") || strings.Contains(out, "stdin-secret") {
		t.Fatalf("stdin credential handling output = %q", out)
	}
}

func TestAPIKeyStdinRejectsMissingExtraAndConflictingInput(t *testing.T) {
	for _, tc := range []struct {
		name, input string
		args        []string
	}{
		{name: "empty", input: "", args: []string{"--api-key-stdin", "doctor"}},
		{name: "extra", input: "one\ntwo\n", args: []string{"--api-key-stdin", "doctor"}},
		{name: "conflict", input: "one\n", args: []string{"--api-key", "legacy", "--api-key-stdin", "doctor"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := executeRootWithInput(t, bytes.NewBufferString(tc.input), tc.args...); err == nil {
				t.Fatal("expected credential input error")
			}
		})
	}
}

func TestAPIKeyStdinIsBounded(t *testing.T) {
	input := strings.Repeat("x", maxAPIKeyBytes+1)
	_, err := executeRootWithInput(t, bytes.NewBufferString(input), "--api-key-stdin", "doctor")
	if err == nil || !strings.Contains(err.Error(), "exceeds") {
		t.Fatalf("oversized API key error = %v", err)
	}
	if strings.Contains(err.Error(), input) {
		t.Fatal("oversized API key was echoed")
	}
}

func TestStdinOwnershipRejectsPairsAndTripleBeforeReading(t *testing.T) {
	for _, test := range []struct {
		name string
		args []string
	}{
		{
			name: "api key and body",
			args: []string{"--api-key-stdin", "raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "@-"},
		},
		{
			name: "api key and file",
			args: []string{"--api-key-stdin", "raw", "upload-item-file", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--file", "-", "--filename", "fixture.txt"},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			reader := &failOnRead{}
			cmd, err := NewRootCommand()
			if err != nil {
				t.Fatal(err)
			}
			cmd.SetIn(reader)
			cmd.SetArgs(test.args)
			err = cmd.Execute()
			if err == nil || !strings.Contains(err.Error(), "multiple active consumers") {
				t.Fatalf("ownership error = %v", err)
			}
			if reader.touched {
				t.Fatal("stdin was read before ownership rejection")
			}
		})
	}

	reader := &failOnRead{}
	fixture := &cobra.Command{Use: "fixture"}
	fixture.PersistentFlags().Bool("api-key-stdin", false, "")
	fixture.Flags().String("body", "", "")
	fixture.Flags().String("file", "", "")
	if err := fixture.Flags().Set("body", "@-"); err != nil {
		t.Fatal(err)
	}
	if err := fixture.Flags().Set("file", "-"); err != nil {
		t.Fatal(err)
	}
	if err := fixture.PersistentFlags().Set("api-key-stdin", "true"); err != nil {
		t.Fatal(err)
	}
	fixture.SetIn(reader)
	if err := validateStdinOwnership(fixture, nil); err == nil || !strings.Contains(err.Error(), "multiple active consumers") {
		t.Fatalf("triple ownership error = %v", err)
	}
	if reader.touched {
		t.Fatal("stdin was read during triple ownership rejection")
	}
}

func TestRawBodyValidationPrecedesClientConstruction(t *testing.T) {
	reader := &failOnRead{}
	cmd, err := NewRootCommand()
	if err != nil {
		t.Fatal(err)
	}
	cmd.SetIn(reader)
	cmd.SetArgs([]string{"--api-key-stdin", "raw", "create-item", "--space-id", "1", "--board-id", "2", "--body", "{not-json}"})
	err = cmd.Execute()
	if err == nil || !strings.Contains(err.Error(), "invalid JSON in --body") {
		t.Fatalf("body validation error = %v", err)
	}
	if reader.touched {
		t.Fatal("API key stdin was read before local body validation")
	}
}

type failOnRead struct {
	touched bool
}

func (reader *failOnRead) Read([]byte) (int, error) {
	reader.touched = true
	return 0, errors.New("stdin must not be read")
}

func TestItemsExportCSV(t *testing.T) {
	fixtureItems := readExportFixture(t, "items.json")
	useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/items") {
			return workflowResponse(200, `{"data":`+string(fixtureItems)+`,"hasMore":false}`), nil
		}
		return workflowResponse(200, `{"fields":[]}`), nil
	})

	for _, tc := range []struct {
		name string
		mode string
		want string
	}{
		{name: "default-spreadsheet", want: "items.safe.csv"},
		{name: "spreadsheet", mode: "spreadsheet", want: "items.safe.csv"},
		{name: "raw", mode: "raw", want: "items.raw.csv"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			args := []string{
				"items-export",
				"--space-id", "1",
				"--board-id", "2",
				"--format", "csv",
			}
			if tc.mode != "" {
				args = append(args, "--csv-safety", tc.mode)
			}
			out, err := executeRoot(t, args...)
			if err != nil {
				t.Fatalf("items-export csv returned error: %v", err)
			}
			want := streamingExportFixture(t, tc.want)
			if out != want {
				t.Fatalf("csv output mismatch.\n got: %q\nwant: %q", out, want)
			}
		})
	}
}

func TestItemsExportCSVRejectsUnknownSafetyMode(t *testing.T) {
	_, err := executeRoot(t, "--api-key", "from-flag", "items-export", "--space-id", "1", "--board-id", "2", "--format", "csv", "--csv-safety", "unsafe")
	if err == nil || !strings.Contains(err.Error(), "--csv-safety") {
		t.Fatalf("error = %v", err)
	}
}

func TestItemsExportStreamsAndReportsExactContinuationAtItemCap(t *testing.T) {
	var pages []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1/public/spaces/1/boards/2" {
			_, _ = w.Write([]byte(`{"id":2,"fields":[]}`))
			return
		}
		page := r.URL.Query().Get("page")
		pages = append(pages, page)
		if page == "2" {
			_, _ = w.Write([]byte(`{"data":[{"id":3}],"hasMore":false}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":1},{"id":2}],"hasMore":true}`))
	}))
	defer server.Close()

	t.Setenv("PLAKY115_API_KEY", "from-env")
	stdout, _, err := executeRootStreams(t, nil,
		"--server-url", server.URL,
		"items-export", "--space-id", "1", "--board-id", "2", "--format", "jsonl", "--max-items", "1")
	if err == nil || !strings.Contains(err.Error(), "next-page=1") || !strings.Contains(err.Error(), "next-index=1") {
		t.Fatalf("bounded export error = %v", err)
	}
	if stdout != "{\"id\":1}\n" {
		t.Fatalf("bounded export stdout = %q", stdout)
	}
	if len(pages) != 1 || pages[0] != "1" {
		t.Fatalf("bounded export fetched pages = %v", pages)
	}
}

func TestItemsExportResumesBeyondThePageCapNumber(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("page") == "10000" {
			_, _ = w.Write([]byte(`{"data":[{"id":1}],"hasMore":true}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":2}],"hasMore":false}`))
	}))
	defer server.Close()

	t.Setenv("PLAKY115_API_KEY", "from-env")
	stdout, _, err := executeRootStreams(t, nil,
		"--server-url", server.URL,
		"items-export", "--space-id", "1", "--board-id", "2", "--page-size", "1", "--page", "10000")
	if err != nil || stdout != "{\"id\":1}\n{\"id\":2}\n" {
		t.Fatalf("resumed export = %q, err %v", stdout, err)
	}

	requests := 0
	useWorkflowTransport(t, func(*http.Request) (*http.Response, error) {
		requests++
		return workflowResponse(200, `{"data":[{"id":1}],"hasMore":true}`), nil
	})
	_, _, err = executeRootStreams(t, nil,
		"items-export", "--space-id", "1", "--board-id", "2", "--page-size", "1", "--page", "5", "--max-items", "20000")
	if err == nil || err.Error() != "pagination aborted after 10000 pages" || requests != maxPaginationPages {
		t.Fatalf("runaway export made %d requests, err %v", requests, err)
	}
}

func TestItemsExportCSVFetchesBoardBeforeStreamingRows(t *testing.T) {
	var order []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/public/spaces/1/boards/2":
			order = append(order, "board")
			_, _ = w.Write([]byte(`{"id":2,"fields":[{"key":"status","name":"Status"}]}`))
		case "/v1/public/spaces/1/boards/2/items":
			order = append(order, "items")
			_, _ = w.Write([]byte(`{"data":[{"id":1,"title":"A","fields":[{"key":"status","name":"Status","value":"Open"}]}],"hasMore":false}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	t.Setenv("PLAKY115_API_KEY", "from-env")
	stdout, _, err := executeRootStreams(t, nil,
		"--server-url", server.URL,
		"items-export", "--space-id", "1", "--board-id", "2", "--format", "csv")
	if err != nil {
		t.Fatalf("CSV export error = %v", err)
	}
	if len(order) < 2 || order[0] != "board" || order[1] != "items" {
		t.Fatalf("CSV request order = %v", order)
	}
	if !strings.Contains(stdout, "Status") || !strings.Contains(stdout, "Open") {
		t.Fatalf("CSV output = %q", stdout)
	}
}

func streamingExportFixture(t *testing.T, name string) string {
	t.Helper()
	rows, err := csv.NewReader(bytes.NewReader(readExportFixture(t, name))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	header := strings.Split("Status,archived,board,commentCount,createdAt,createdBy,deleted,deletedAt,fileCount,flag,group,id,minus,notes,nothing,parent,ranking,space,subitems,subscribedTeams,subscribedUsers,tabbed,title,unicode", ",")
	header = append(header, rows[0][slices.Index(rows[0], "Boolean"):]...)
	var out bytes.Buffer
	writer := csv.NewWriter(&out)
	if err := writer.Write(header); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range rows[1:] {
		row := make([]string, len(header))
		for j, column := range header {
			if index := slices.Index(rows[0], column); index >= 0 {
				row[j] = fixture[index]
			}
		}
		if err := writer.Write(row); err != nil {
			t.Fatal(err)
		}
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		t.Fatal(err)
	}
	return out.String()
}

func readExportFixture(t *testing.T, name string) []byte {
	t.Helper()
	_, filename, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("resolve export fixture path")
	}
	path := filepath.Join(filepath.Dir(filename), "..", "..", "..", "test", "fixtures", "export", name)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read export fixture %s: %v", name, err)
	}
	return data
}

func TestVersionFlagReportsBuildInfo(t *testing.T) {
	out, err := executeRoot(t, "--version")
	if err != nil {
		t.Fatalf("--version returned error: %v", err)
	}
	if !strings.Contains(out, "plaky115 version dev") {
		t.Fatalf("--version did not report the version, output:\n%s", out)
	}
	if !strings.Contains(out, "built unknown") {
		t.Fatalf("--version did not report the build time, output:\n%s", out)
	}
}

func TestDoctorFallsBackToEnvironment(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "from-env")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	out, err := executeRoot(t, "doctor")
	if err != nil {
		t.Fatalf("doctor returned error: %v", err)
	}
	if !strings.Contains(out, "apiKeyConfigured : yes") {
		t.Fatalf("doctor did not use PLAKY115_API_KEY, output:\n%s", out)
	}
}

func TestHelpWorksWithoutAuth(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	out, err := executeRoot(t, "--help")
	if err != nil {
		t.Fatalf("--help returned error: %v", err)
	}
	if !strings.Contains(out, "Usage:") {
		t.Fatalf("help output missing usage:\n%s", out)
	}
}

func TestRawCommandUsesPersistentFlagClient(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	var sawAuth bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/public/spaces" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		sawAuth = r.Header.Get("X-API-Key") == "from-flag"
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[],"hasMore":false}`))
	}))
	defer server.Close()

	_, err := executeRoot(t, "--api-key", "from-flag", "--server-url", server.URL, "raw", "list-spaces")
	if err != nil {
		t.Fatalf("raw list-spaces returned error: %v", err)
	}
	if !sawAuth {
		t.Fatal("raw command did not pass --api-key to HTTP client")
	}
}

func TestRawCommandRejectsInvalidIDBeforeRequest(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	var gotPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.EscapedPath()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"space/with slash"}`))
	}))
	defer server.Close()

	_, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"raw", "get-space",
		"--space-id", "space/with slash",
	)
	if err == nil || !strings.Contains(err.Error(), "invalid non-negative int64 ID") {
		t.Fatalf("raw get-space error = %v", err)
	}
	if gotPath != "" {
		t.Fatalf("invalid ID reached API path %q", gotPath)
	}
}

func TestRawCreatePassesIdempotencyKeyAndInlineBody(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	var gotIdempotency string
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotIdempotency = r.Header.Get("Idempotency-Key")
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Fatalf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":1}`))
	}))
	defer server.Close()

	_, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"raw", "create-item",
		"--space-id", "1",
		"--board-id", "2",
		"--idempotency-key", "import-1",
		"--body", `{"title":"From raw"}`,
	)
	if err != nil {
		t.Fatalf("raw create-item returned error: %v", err)
	}
	if gotIdempotency != "import-1" {
		t.Fatalf("Idempotency-Key header = %q", gotIdempotency)
	}
	if gotBody["title"] != "From raw" {
		t.Fatalf("body title = %#v", gotBody)
	}
}

func TestRawWriteRequiresBody(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	called := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		t.Fatalf("raw write without --body should not call API")
	}))
	defer server.Close()

	out, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"raw", "create-item",
		"--space-id", "1",
		"--board-id", "2",
	)
	if err == nil {
		t.Fatalf("raw create-item without --body succeeded, output:\n%s", out)
	}
	if called {
		t.Fatal("raw create-item without --body called API")
	}
	if !strings.Contains(err.Error(), "--body is required") {
		t.Fatalf("error = %v", err)
	}
}

func TestRawDeleteRequiresConfirm(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	called := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		t.Fatalf("raw delete without --confirm should not call API")
	}))
	defer server.Close()

	out, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"raw", "delete-item",
		"--space-id", "1",
		"--board-id", "2",
		"--item-id", "3",
	)
	if err == nil {
		t.Fatalf("raw delete-item without --confirm succeeded, output:\n%s", out)
	}
	if called {
		t.Fatal("raw delete-item without --confirm called API")
	}
	if !strings.Contains(err.Error(), "--confirm is required") {
		t.Fatalf("error = %v", err)
	}
}

func TestRawDeleteWithConfirmCallsAPI(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	var gotPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if r.Method != http.MethodDelete {
			t.Fatalf("method = %s", r.Method)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"deleted":true}`))
	}))
	defer server.Close()

	_, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"raw", "delete-item",
		"--space-id", "1",
		"--board-id", "2",
		"--item-id", "3",
		"--confirm",
	)
	if err != nil {
		t.Fatalf("raw delete-item --confirm returned error: %v", err)
	}
	if gotPath != "/v1/public/spaces/1/boards/2/items/3" {
		t.Fatalf("path = %s", gotPath)
	}
}

func TestRawBodyReadsJSONFile(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	payload := t.TempDir() + "/payload.json"
	if err := os.WriteFile(payload, []byte(`{"title":"From file"}`), 0o600); err != nil {
		t.Fatalf("write payload: %v", err)
	}
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Fatalf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":1}`))
	}))
	defer server.Close()

	_, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"raw", "create-item",
		"--space-id", "1",
		"--board-id", "2",
		"--body", "@"+payload,
	)
	if err != nil {
		t.Fatalf("raw create-item returned error: %v", err)
	}
	if gotBody["title"] != "From file" {
		t.Fatalf("body title = %#v", gotBody)
	}
}

func TestRawBodyReadsStdin(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")

	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Fatalf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":1}`))
	}))
	defer server.Close()

	_, err := executeRootWithInput(t,
		bytes.NewBufferString(`{"title":"From stdin"}`),
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"raw", "create-item",
		"--space-id", "1",
		"--board-id", "2",
		"--body", "@-",
	)
	if err != nil {
		t.Fatalf("raw create-item returned error: %v", err)
	}
	if gotBody["title"] != "From stdin" {
		t.Fatalf("body title = %#v", gotBody)
	}
}

func TestPersistentTimeoutAndUserAgentFlagsConfigureClient(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "")
	t.Setenv("PLAKY115_API_KEY_AUTH", "")
	cmd, err := NewRootCommand()
	if err != nil {
		t.Fatalf("NewRootCommand() error = %v", err)
	}
	cmd.SetArgs([]string{"--api-key", "from-flag", "--timeout", "7s", "--user-agent", "agent-test/1.0", "doctor"})
	if err := cmd.ParseFlags([]string{"--api-key", "from-flag", "--timeout", "7s", "--user-agent", "agent-test/1.0"}); err != nil {
		t.Fatalf("parse flags: %v", err)
	}
	client, err := buildClient(&keySource{root: cmd})
	if err != nil {
		t.Fatalf("buildClient: %v", err)
	}
	if client.Timeout() != 7*time.Second {
		t.Fatalf("timeout = %s", client.Timeout())
	}
	if client.UserAgent() != "agent-test/1.0" {
		t.Fatalf("user agent = %q", client.UserAgent())
	}
}

func TestNegativeTimeoutFlagFailsBeforeClientConstruction(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "fixture")
	out, err := executeRoot(t, "--timeout", "-1s", "doctor")
	if err == nil {
		t.Fatalf("negative --timeout succeeded, output:\n%s", out)
	}
	if err.Error() != "--timeout must be non-negative" {
		t.Fatalf("error = %q", err)
	}
}

func TestFormatErrorRedactsAPIKeyShapedValues(t *testing.T) {
	key := "plk_" + strings.Repeat("A", 16) + "_SECRET-ABC123"
	var out bytes.Buffer
	PrintError(&out, errors.New("upstream echoed "+key), false)
	got := out.String()
	if strings.Contains(got, key) {
		t.Fatalf("formatted error leaked key: %s", got)
	}
	if strings.Contains(got, "SECRET") || strings.Contains(got, "ABC123") {
		t.Fatalf("formatted error leaked key suffix: %s", got)
	}
	if !strings.Contains(got, "[REDACTED_PLAKY_API_KEY]") {
		t.Fatalf("formatted error missing redaction marker: %s", got)
	}
}

func TestItemsBulkUpdateRedactsEmbeddedErrorDetails(t *testing.T) {
	key := "plk_" + "TEST_SECRET_ABC123"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"message":"echoed ` + key + `"}`))
	}))
	defer server.Close()

	payload := t.TempDir() + "/updates.json"
	if err := os.WriteFile(payload, []byte(`[{"spaceId":"1","boardId":"2","itemId":"3","body":{"Status":"Done"}}]`), 0o600); err != nil {
		t.Fatalf("write payload: %v", err)
	}

	out, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"items-bulk-update",
		"--file", payload,
	)
	if _, ok := err.(*PartialBatchError); !ok {
		t.Fatalf("want partial batch error, got %v", err)
	}
	if strings.Contains(out, key) || strings.Contains(out, "SECRET_ABC123") {
		t.Fatalf("bulk update output leaked key: %s", out)
	}
	if !strings.Contains(out, "[REDACTED_PLAKY_API_KEY]") {
		t.Fatalf("bulk update output missing redaction marker: %s", out)
	}
}

func TestGoSDKErrorBodyIsRedacted(t *testing.T) {
	key := "plk_" + strings.Repeat("B", 16) + "_SECRET-ABC123"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"message":"echoed ` + key + `"}`))
	}))
	defer server.Close()

	client, err := plakysdk.New(plakysdk.ClientOptions{APIKey: "test", ServerURL: server.URL})
	if err != nil {
		t.Fatalf("new client: %v", err)
	}
	var out any
	err = client.Do(t.Context(), plakysdk.Request{Method: http.MethodGet, Path: "/boom"}, &out)
	if err == nil {
		t.Fatal("expected API error")
	}
	var apiErr *plakysdk.APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("error type = %T", err)
	}
	if strings.Contains(apiErr.Message, key) || !strings.Contains(apiErr.Message, "[REDACTED_PLAKY_API_KEY]") {
		t.Fatalf("APIError message = %q", apiErr.Message)
	}
}

func TestWorkspaceMapDrainsPaginatedSpacesAndBoards(t *testing.T) {
	server := pagedWorkspaceServer(t)
	defer server.Close()
	client, err := plakysdk.New(plakysdk.ClientOptions{APIKey: "test", ServerURL: server.URL})
	if err != nil {
		t.Fatalf("new client: %v", err)
	}
	cmd := newWorkspaceMapCommand(staticClientFactory(client))
	var out bytes.Buffer
	cmd.SetOut(&out)

	if err := cmd.Execute(); err != nil {
		t.Fatalf("workspace-map returned error: %v", err)
	}

	var got []map[string]any
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("decode workspace-map output: %v\n%s", err, out.String())
	}
	if len(got) != 2 {
		t.Fatalf("workspace-map should include both paged spaces, got %d: %s", len(got), out.String())
	}
}

func TestRequestsPerMinuteSpacesTheRequestsOfACommand(t *testing.T) {
	paged := pagedWorkspaceServer(t)
	defer paged.Close()
	var mu sync.Mutex
	var times []time.Time
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		times = append(times, time.Now())
		mu.Unlock()
		paged.Config.Handler.ServeHTTP(w, r)
	}))
	defer server.Close()
	t.Setenv("PLAKY115_API_KEY", "pacing-fixture-key")
	var stdout, stderr bytes.Buffer
	started := time.Now()
	if code := Run([]string{"--server-url", server.URL, "--requests-per-minute", "1500", "workspace-map"}, &stdout, &stderr); code != 0 || len(times) < 3 {
		t.Fatalf("exit %d, %d requests, stderr %s", code, len(times), &stderr)
	}
	for turn, at := range times {
		if at.Sub(started) < time.Duration(turn)*40*time.Millisecond {
			t.Fatalf("request %d of %d after %s", turn, len(times), at.Sub(started))
		}
	}
}

func TestCommentsThreadCommandListsComments(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/public/spaces/1/boards/2/items/3/comments" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"id":4,"text":"hello"}]`))
	}))
	defer server.Close()

	out, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"comments-thread",
		"--space-id", "1",
		"--board-id", "2",
		"--item-id", "3",
	)
	if err != nil {
		t.Fatalf("comments-thread returned error: %v", err)
	}
	if !strings.Contains(out, `"text": "hello"`) {
		t.Fatalf("comments-thread output = %s", out)
	}
}

func TestReactionsReplaceDryRunDoesNotCallAPI(t *testing.T) {
	called := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		t.Fatalf("dry-run should not call API")
	}))
	defer server.Close()

	out, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"reactions-replace",
		"--space-id", "1",
		"--board-id", "2",
		"--item-id", "3",
		"--comment-id", "4",
		"--body", `{"reactions":[{"value":"1f44d"}]}`,
		"--dry-run",
	)
	if err != nil {
		t.Fatalf("reactions-replace --dry-run returned error: %v", err)
	}
	if called {
		t.Fatal("dry-run called API")
	}
	if !strings.Contains(out, `"dryRun": true`) || !strings.Contains(out, "replaceCommentReactions") {
		t.Fatalf("dry-run output = %s", out)
	}
}

func TestReactionsReplaceCallsAPI(t *testing.T) {
	var gotPath string
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Fatalf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()

	_, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"reactions-replace",
		"--space-id", "1",
		"--board-id", "2",
		"--item-id", "3",
		"--comment-id", "4",
		"--body", `{"reactions":[{"value":"1f44d"}]}`,
	)
	if err != nil {
		t.Fatalf("reactions-replace returned error: %v", err)
	}
	if gotPath != "/v1/public/spaces/1/boards/2/items/3/comments/4/reactions" {
		t.Fatalf("path = %s", gotPath)
	}
	if gotBody["reactions"] == nil {
		t.Fatalf("body = %#v", gotBody)
	}
}

func TestFindItemsDrainsAllPages(t *testing.T) {
	server := pagedWorkspaceServer(t)
	defer server.Close()
	client, err := plakysdk.New(plakysdk.ClientOptions{APIKey: "test", ServerURL: server.URL})
	if err != nil {
		t.Fatalf("new client: %v", err)
	}
	cmd := newFindCommand(staticClientFactory(client))
	cmd.SetArgs([]string{"--type", "item", "--query", "target", "--space-id", "1", "--board-id", "10"})
	var out bytes.Buffer
	cmd.SetOut(&out)

	if err := cmd.Execute(); err != nil {
		t.Fatalf("find returned error: %v", err)
	}

	var got struct {
		Data      []map[string]any `json:"data"`
		Scanned   int              `json:"scanned"`
		Matched   int              `json:"matched"`
		Truncated bool             `json:"truncated"`
		NextPage  *int             `json:"nextPage"`
	}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("decode find output: %v\n%s", err, out.String())
	}
	if len(got.Data) != 1 || got.Data[0]["id"] != float64(99) {
		t.Fatalf("find should include target item from page 2, got: %s", out.String())
	}
	if got.Scanned != 2 || got.Matched != 1 || got.Truncated || got.NextPage != nil {
		t.Fatalf("find completeness metadata = %#v", got)
	}
}

func TestFindItemsReportsTruncationAtScanLimit(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":1,"title":"first"}],"hasMore":true}`))
	}))
	defer server.Close()

	out, err := executeRoot(t,
		"--api-key", "from-flag",
		"--server-url", server.URL,
		"find", "--type", "item", "--query", "first", "--space-id", "1", "--board-id", "2", "--limit", "1",
	)
	if err != nil {
		t.Fatalf("find returned error: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("decode find output: %v\n%s", err, out)
	}
	if got["scanned"] != float64(1) || got["matched"] != float64(1) || got["truncated"] != true || got["nextPage"] != float64(2) {
		t.Fatalf("find truncation metadata = %s", out)
	}
	if requests != 1 {
		t.Fatalf("find made %d requests, want 1", requests)
	}
}

func TestFindItemsMatchesIntegerFieldValuesByDecimalDigits(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[` +
			`{"id":1,"title":"a","fields":[{"key":"n","value":1234567}]},` +
			`{"id":2,"title":"b","fields":[{"key":"n","value":[{"amount":20000000}]}]},` +
			`{"id":3,"title":"c","fields":[{"key":"n","value":7}]}` +
			`],"hasMore":false}`))
	}))
	defer server.Close()

	for query, wantID := range map[string]float64{"1234567": 1, "20000000": 2} {
		out, err := executeRoot(t,
			"--api-key", "from-flag",
			"--server-url", server.URL,
			"find", "--type", "item", "--query", query, "--space-id", "1", "--board-id", "2",
		)
		if err != nil {
			t.Fatalf("find %s returned error: %v", query, err)
		}
		var got struct {
			Data []struct {
				ID float64 `json:"id"`
			} `json:"data"`
		}
		if err := json.Unmarshal([]byte(out), &got); err != nil {
			t.Fatalf("decode find output: %v\n%s", err, out)
		}
		if len(got.Data) != 1 || got.Data[0].ID != wantID {
			t.Fatalf("find %s = %s, want only item %v", query, out, wantID)
		}
	}
}

func staticClientFactory(client *plakysdk.Client) clientFactory {
	return func(*cobra.Command) (*plakysdk.Client, error) {
		return client, nil
	}
}

func pagedWorkspaceServer(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		page := r.URL.Query().Get("page")
		if page == "" {
			page = "1"
		}
		switch r.URL.Path {
		case "/v1/public/spaces":
			if page == "1" {
				_, _ = w.Write([]byte(`{"data":[{"id":1,"title":"Ops"}],"hasMore":true}`))
				return
			}
			_, _ = w.Write([]byte(`{"data":[{"id":2,"title":"Eng"}],"hasMore":false}`))
		case "/v1/public/spaces/1/boards":
			_, _ = w.Write([]byte(`{"data":[{"id":10,"title":"Roadmap"}],"hasMore":false}`))
		case "/v1/public/spaces/2/boards":
			_, _ = w.Write([]byte(`{"data":[{"id":20,"title":"Bugs"}],"hasMore":false}`))
		case "/v1/public/spaces/1/boards/10/items":
			if page == "1" {
				_, _ = w.Write([]byte(`{"data":[{"id":1,"title":"first"}],"hasMore":true}`))
				return
			}
			_, _ = w.Write([]byte(`{"data":[{"id":99,"title":"target item"}],"hasMore":false}`))
		default:
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
	}))
}

func TestZeroTimeoutUsesDocumentedDefault(t *testing.T) {
	t.Setenv("PLAKY115_API_KEY", "fixture")
	root, err := NewRootCommand()
	if err != nil {
		t.Fatal(err)
	}
	if err := root.ParseFlags([]string{"--timeout", "0s"}); err != nil {
		t.Fatal(err)
	}
	client, err := buildClient(&keySource{root: root})
	if err != nil {
		t.Fatal(err)
	}
	if client.Timeout() != 30*time.Second {
		t.Fatalf("timeout = %v", client.Timeout())
	}
}
