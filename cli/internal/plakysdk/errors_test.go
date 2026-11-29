package plakysdk

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

type redactionCorpus struct {
	Marker string `json:"marker"`
	Cases  []struct {
		Name          string   `json:"name"`
		InputParts    []string `json:"inputParts"`
		ExpectedParts []string `json:"expectedParts"`
	} `json:"cases"`
}

func loadRedactionCorpus(t *testing.T) redactionCorpus {
	t.Helper()
	_, filename, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("resolve test fixture location")
	}
	path := filepath.Join(filepath.Dir(filename), "..", "..", "..", "test", "fixtures", "security", "plaky-api-key-cases.json")
	source, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read redaction corpus: %v", err)
	}
	if apiKeyPattern.Match(source) {
		t.Fatal("redaction corpus contains a complete token-shaped value")
	}
	var corpus redactionCorpus
	if err := json.Unmarshal(source, &corpus); err != nil {
		t.Fatalf("decode redaction corpus: %v", err)
	}
	return corpus
}

func corpusCase(t *testing.T, corpus redactionCorpus, name string) string {
	t.Helper()
	for _, entry := range corpus.Cases {
		if entry.Name == name {
			return strings.Join(entry.InputParts, "")
		}
	}
	t.Fatalf("missing redaction corpus case %q", name)
	return ""
}

func TestRedactSecretsSharedCorpus(t *testing.T) {
	corpus := loadRedactionCorpus(t)
	for _, entry := range corpus.Cases {
		t.Run(entry.Name, func(t *testing.T) {
			got := RedactSecrets(strings.Join(entry.InputParts, ""))
			want := strings.Join(entry.ExpectedParts, "")
			if got != want {
				t.Fatalf("RedactSecrets() = %q, want %q", got, want)
			}
		})
	}
}

func TestRedactorRemovesTheExactConfiguredKey(t *testing.T) {
	corpus := loadRedactionCorpus(t)
	shaped := corpusCase(t, corpus, "stops-at-punctuation")
	for name, test := range map[string]struct{ key, text, want string }{
		"no recognizable shape":     {"not-a-prefixed-fixture-value", `{"message":"bad key not-a-prefixed-fixture-value"}`, `{"message":"bad key ` + corpus.Marker + `"}`},
		"every occurrence":          {"opaque-key-0001", "opaque-key-0001 and opaque-key-0001", corpus.Marker + " and " + corpus.Marker},
		"tail outside the grammar":  {shaped + "+tail/==", "key " + shaped + "+tail/== end", "key " + corpus.Marker + " end"},
		"shape of another key":      {"opaque-key-0001", "other " + shaped, "other " + corpus.Marker + ".rest"},
		"JSON-escaped":              {`quote"back\slash`, `{"message":"quote\"back\\slash"}`, `{"message":"` + corpus.Marker + `"}`},
		"JSON-escaped trailing":     {`trailing-quote"`, `{"message":"trailing-quote\""}`, `{"message":"` + corpus.Marker + `"}`},
		"configured with padding":   {" \topaque-key-0001\r\n", "saw opaque-key-0001.", "saw " + corpus.Marker + "."},
		"short once trimmed":        {"  1234567  ", "id 1234567", "id 1234567"},
		"shortest exact value":      {"12345678", "id 12345678", "id " + corpus.Marker},
		"below the exact threshold": {"1234567", "id 1234567", "id 1234567"},
		"one byte":                  {"a", "a banana", "a banana"},
		"empty":                     {"", "nothing to find", "nothing to find"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := NewRedactor(test.key).Redact(test.text); got != test.want {
				t.Fatalf("Redact() = %q, want %q", got, test.want)
			}
		})
	}

	// The bound is applied after redaction: a key that straddles it is never
	// cut into a readable prefix.
	const key = "not-a-prefixed-fixture-value"
	for padding := MaxErrorDisplayBytes - len(key) - 2; padding <= MaxErrorDisplayBytes; padding++ {
		got := NewRedactor(key).SafeErrorText(strings.Repeat("a", padding) + key)
		if len(got) > MaxErrorDisplayBytes || strings.Contains(got, key[:4]) {
			t.Fatalf("padding %d: %d bytes ending %q", padding, len(got), got[len(got)-40:])
		}
	}
}

func TestClientRedactsItsOwnKeyFromEveryResponseDerivedError(t *testing.T) {
	const key = "not-a-prefixed-fixture-value"
	for name, respond := range map[string]func(w http.ResponseWriter){
		"error status": func(w http.ResponseWriter) {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"message":"bad key ` + key + `"}`))
		},
		"undocumented success status": func(w http.ResponseWriter) { w.WriteHeader(http.StatusAccepted) },
	} {
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			t.Run(name+" "+method, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("X-Request-ID", "req-"+r.Header.Get("X-API-Key"))
					respond(w)
				}))
				defer server.Close()
				retries := 0
				client, err := New(ClientOptions{APIKey: key, ServerURL: server.URL, MaxRetries: &retries})
				if err != nil {
					t.Fatal(err)
				}
				err = client.Do(t.Context(), Request{Method: method, Path: "/v1/public/spaces", ExpectedStatuses: []int{200}}, nil)
				if err == nil {
					t.Fatal("expected an error")
				}
				text := err.Error()
				var apiErr *APIError
				if errors.As(err, &apiErr) {
					text += apiErr.Message + string(apiErr.Body) + apiErr.RequestID
				}
				if strings.Contains(text, key) || !strings.Contains(text, apiKeyRedactionMarker) {
					t.Fatalf("error text = %q", text)
				}
			})
		}
	}
}

func TestSecretAPIErrorBodyUsesCanonicalMarker(t *testing.T) {
	corpus := loadRedactionCorpus(t)
	first := corpusCase(t, corpus, "shortest-tail")
	second := corpusCase(t, corpus, "hyphen")
	body := []byte(`{"message":"` + first + ` then ` + second + `"}`)

	apiErr := Redactor{}.decodeError(400, body, http.Header{"X-Request-Id": {"request-id"}})
	want := `{"message":"` + corpus.Marker + ` then ` + corpus.Marker + `"}`
	if apiErr.Message != want || string(apiErr.Body) != want {
		t.Fatalf("redacted API error = %q / %q, want %q", apiErr.Message, apiErr.Body, want)
	}
}
