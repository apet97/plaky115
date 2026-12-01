package cli

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func runDoctor(t *testing.T, status int, env map[string]string, stdin string, args ...string) (int, string, string, []string) {
	t.Helper()
	var requests []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.Method+" "+r.URL.Path+" "+r.Header.Get("X-API-Key"))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"id":1,"message":"refused"}`))
	}))
	defer server.Close()
	for _, name := range []string{"PLAKY115_API_KEY", "PLAKY115_API_KEY_AUTH"} {
		t.Setenv(name, env[name])
	}
	if stdin != "" {
		path := filepath.Join(t.TempDir(), "stdin")
		if err := os.WriteFile(path, []byte(stdin), 0o600); err != nil {
			t.Fatal(err)
		}
		file, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		previous := os.Stdin
		os.Stdin = file
		defer func() { os.Stdin = previous }()
	}
	var stdout, stderr bytes.Buffer
	code := Run(append([]string{"--server-url", server.URL, "--max-retries", "0", "doctor"}, args...), &stdout, &stderr)
	return code, stdout.String(), stderr.String(), requests
}

func TestDoctorNamesTheSourceOfTheKeyAndNeverTheKey(t *testing.T) {
	const key = "doctor-fixture-key"
	for source, given := range map[string]struct {
		env   map[string]string
		stdin string
		args  []string
	}{
		"PLAKY115_API_KEY":      {env: map[string]string{"PLAKY115_API_KEY": key, "PLAKY115_API_KEY_AUTH": "doctor-other-key"}},
		"PLAKY115_API_KEY_AUTH": {env: map[string]string{"PLAKY115_API_KEY_AUTH": key}},
		"--api-key-stdin":       {stdin: key + "\n", args: []string{"--api-key-stdin"}, env: map[string]string{"PLAKY115_API_KEY": "doctor-other-key"}},
		"--api-key":             {args: []string{"--api-key", key}, env: map[string]string{"PLAKY115_API_KEY": "doctor-other-key"}},
	} {
		t.Run(source, func(t *testing.T) {
			for _, format := range []string{"text", "json"} {
				code, stdout, stderr, requests := runDoctor(t, 200, given.env, given.stdin, append(given.args, "--check", "--format", format)...)
				if code != 0 || len(requests) != 1 || requests[0] != "GET /v1/public/users/me "+key {
					t.Fatalf("exit %d, requests %q, stderr %q", code, requests, stderr)
				}
				if strings.Contains(stdout+stderr, "doctor-") {
					t.Fatalf("a key is printed: %q %q", stdout, stderr)
				}
				var report doctorReport
				if format == "json" {
					if err := json.Unmarshal([]byte(stdout), &report); err != nil || report.APIKeySource != source || !report.APIKeyConfigured || report.APIKeyAccepted == nil || !*report.APIKeyAccepted || report.Version != Version || !strings.HasPrefix(report.ServerURL, "http://127.0.0.1:") {
						t.Fatalf("error %v, report %q", err, stdout)
					}
				} else if !strings.HasSuffix(stdout, "\n  apiKeyConfigured : yes\n  apiKeySource     : "+source+"\n  apiKeyAccepted   : yes\n") {
					t.Fatalf("report %q", stdout)
				}
			}
		})
	}
}

func TestDoctorCheckSeparatesARefusedKeyFromAFailedRequest(t *testing.T) {
	configured := map[string]string{"PLAKY115_API_KEY": "doctor-fixture-key"}
	for _, test := range []struct {
		name     string
		status   int
		env      map[string]string
		code     int
		requests int
		report   string
	}{
		{"an accepted key", 200, configured, 0, 1, "  apiKeySource     : PLAKY115_API_KEY\n  apiKeyAccepted   : yes\n"},
		{"a refused key", 401, configured, ExitAPI, 1, "  apiKeySource     : PLAKY115_API_KEY\n  apiKeyAccepted   : no\n"},
		{"a key without permission", 403, configured, ExitAPI, 1, "  apiKeySource     : PLAKY115_API_KEY\n  apiKeyAccepted   : no\n"},
		{"a failed request", 500, configured, ExitAPI, 1, "  apiKeySource     : PLAKY115_API_KEY\n"},
		{"no key", 200, nil, ExitError, 0, "  apiKeyConfigured : no\n"},
	} {
		t.Run(test.name, func(t *testing.T) {
			code, stdout, stderr, requests := runDoctor(t, test.status, test.env, "", "--check")
			if code != test.code || len(requests) != test.requests || !strings.HasSuffix(stdout, test.report) || (code == 0) != (stderr == "") {
				t.Fatalf("exit %d, requests %q, stdout %q, stderr %q", code, requests, stdout, stderr)
			}
		})
	}
	if code, stdout, _, requests := runDoctor(t, 401, configured, ""); code != 0 || len(requests) != 0 || strings.Contains(stdout, "Accepted") {
		t.Fatalf("without --check: exit %d, requests %q, stdout %q", code, requests, stdout)
	}
}

func TestDoctorReportsABlankKeyAsNone(t *testing.T) {
	for _, blank := range []string{"", " ", "\t \n"} {
		code, stdout, _, _ := runDoctor(t, 200, map[string]string{"PLAKY115_API_KEY": blank}, "")
		if code != 0 || !strings.HasSuffix(stdout, "\n  apiKeyConfigured : no\n") {
			t.Fatalf("exit %d, report %q", code, stdout)
		}
	}
}

func TestDoctorRedactsAKeyInTheServerURL(t *testing.T) {
	const key, shaped = "doctor-fixture-key", "plk_" + "fixture0123456789"
	for _, format := range []string{"text", "json"} {
		t.Setenv("PLAKY115_API_KEY", key)
		var stdout, stderr bytes.Buffer
		code := Run([]string{"--server-url", "https://" + key + ".example.test/" + shaped, "doctor", "--format", format}, &stdout, &stderr)
		if code != 0 || strings.Contains(stdout.String(), key) || strings.Contains(stdout.String(), shaped) ||
			!strings.Contains(stdout.String(), "https://[REDACTED_PLAKY_API_KEY].example.test/[REDACTED_PLAKY_API_KEY]") {
			t.Fatalf("exit %d, report %q, stderr %q", code, &stdout, &stderr)
		}
	}
}
