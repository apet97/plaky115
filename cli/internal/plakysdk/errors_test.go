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
	var corpus redactionCorpus
	readSecurityFixture(t, "plaky-api-key-cases.json", &corpus)
	return corpus
}

// readSecurityFixture decodes a shared redaction corpus. Both corpora spell
// token-shaped values in parts, so neither file holds one.
func readSecurityFixture(t *testing.T, name string, corpus any) {
	t.Helper()
	_, filename, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("resolve test fixture location")
	}
	source, err := os.ReadFile(filepath.Join(filepath.Dir(filename), "..", "..", "..", "test", "fixtures", "security", name))
	if err != nil {
		t.Fatalf("read redaction corpus: %v", err)
	}
	if apiKeyPattern.Match(source) {
		t.Fatal("redaction corpus contains a complete token-shaped value")
	}
	if err := json.Unmarshal(source, corpus); err != nil {
		t.Fatalf("decode redaction corpus: %v", err)
	}
}

// The configured-key corpus is shared with the TypeScript SDK: the same key
// must be remembered or ignored, and the same text produced, by both.
func TestRedactorConfiguredKeyCorpus(t *testing.T) {
	var corpus struct {
		Marker           string `json:"marker"`
		MinimumKeyLength int    `json:"minimumKeyLength"`
		Cases            []struct {
			Name          string   `json:"name"`
			KeyParts      []string `json:"keyParts"`
			InputPadding  int      `json:"inputPadding"`
			InputParts    []string `json:"inputParts"`
			ExpectedParts []string `json:"expectedParts"`
			Note          string   `json:"note"`
		} `json:"cases"`
	}
	readSecurityFixture(t, "plaky-configured-key-cases.json", &corpus)
	if corpus.Marker != apiKeyRedactionMarker || corpus.MinimumKeyLength != MinExactRedactionLength || len(corpus.Cases) == 0 {
		t.Fatalf("corpus marker %q, minimum %d, %d cases", corpus.Marker, corpus.MinimumKeyLength, len(corpus.Cases))
	}
	for _, entry := range corpus.Cases {
		t.Run(entry.Name, func(t *testing.T) {
			if entry.Note == "" {
				t.Fatal("the case does not say what it decides")
			}
			key := strings.Join(entry.KeyParts, "")
			padding := strings.Repeat("a", entry.InputPadding)
			input := padding + strings.Join(entry.InputParts, "")
			want := padding + strings.Join(entry.ExpectedParts, "")
			redactor := NewRedactor(key)
			got := redactor.Redact(input)
			if got != want {
				t.Fatalf("Redact() = %q, want %q", got, want)
			}
			if again := redactor.Redact(got); again != got {
				t.Fatalf("redacting twice changed the text to %q", again)
			}
			// The SDK remembers every key it was given, so its loader runs
			// all cases with all keys. No other case's key may occur in what
			// this case expects.
			for _, other := range corpus.Cases {
				if changed := NewRedactor(strings.Join(other.KeyParts, "")).Redact(want); changed != want {
					t.Fatalf("the key of case %q also occurs in this case: %q", other.Name, changed)
				}
			}
			// The Go CLI bounds what it prints. The bound comes after
			// redaction, so a key that straddles it is never cut into a
			// readable head.
			if entry.InputPadding > 0 {
				for shift := -len(key); shift <= len(key); shift++ {
					text := strings.Repeat("a", entry.InputPadding+shift) + strings.Join(entry.InputParts, "")
					bounded := redactor.SafeErrorText(text)
					if len(bounded) > MaxErrorDisplayBytes || strings.Contains(bounded, key[:4]) {
						t.Fatalf("shift %d: %d bytes ending %q", shift, len(bounded), bounded[len(bounded)-40:])
					}
				}
			}
		})
	}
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

// Cases the shared corpus has no reason to carry: they concern how this
// implementation spells the escaped form and what it does with no key.
func TestRedactorEscapedFormsAndAbsentKey(t *testing.T) {
	const (
		lineSeparator = string(rune(0x2028))
		noBreakSpace  = string(rune(0x00A0))
	)
	corpus := loadRedactionCorpus(t)
	shaped := corpusCase(t, corpus, "stops-at-punctuation")
	for name, test := range map[string]struct{ key, text, want string }{
		"shape of another key":   {"opaque-key-0001", "other " + shaped, "other " + corpus.Marker + ".rest"},
		"escaped trailing quote": {`trailing-quote"`, `{"message":"trailing-quote\""}`, `{"message":"` + corpus.Marker + `"}`},
		"escaped control":        {"tab\there\x01\x1f", `{"message":"tab\there\u0001\u001f"}`, `{"message":"` + corpus.Marker + `"}`},
		// JSON.stringify leaves U+2028 as it is; encoding/json escapes it.
		"separator not escaped": {"line" + lineSeparator + "separator", "raw line" + lineSeparator + "separator, escaped line\\u2028separator", "raw " + corpus.Marker + ", escaped line\\u2028separator"},
		"empty":                 {"", "nothing to find", "nothing to find"},
		"whitespace only":       {" \t" + noBreakSpace + " ", "nothing " + noBreakSpace + " to find", "nothing " + noBreakSpace + " to find"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := NewRedactor(test.key).Redact(test.text); got != test.want {
				t.Fatalf("Redact() = %q, want %q", got, test.want)
			}
		})
	}
}

// A run can be given several keys, and one can contain another.
func TestRedactorReplacesEveryKeyAndTheLongerOneWhole(t *testing.T) {
	marker := loadRedactionCorpus(t).Marker
	const short, long = "fixture-key", "fixture-key-and-more"
	for _, keys := range [][]string{{short, long, short, "", "tiny"}, {long, short}} {
		redactor := NewRedactor(keys...)
		if got, want := redactor.Redact("a "+long+" b "+short+" tiny"), "a "+marker+" b "+marker+" tiny"; got != want {
			t.Errorf("Redact() = %q, want %q", got, want)
		}
		if redactor.RedactToken(long) != marker || redactor.RedactToken(short) != marker || redactor.RedactToken(long+"x") != long+"x" {
			t.Errorf("a token is replaced when it equals one of the keys: %v", keys)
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
					text += apiErr.Message + apiErr.RequestID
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
	if apiErr.Message != want {
		t.Fatalf("redacted API error = %q, want %q", apiErr.Message, want)
	}
}
