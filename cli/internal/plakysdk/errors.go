package plakysdk

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	downloadFailed        = "item file download failed"
	apiKeyRedactionMarker = "[REDACTED_PLAKY_API_KEY]"
	MaxErrorDisplayBytes  = 4 * 1024
)

// MinExactRedactionBytes is the shortest configured API key that is redacted by
// exact value. Replacing every occurrence of a shorter value would shred
// unrelated text and mark where the value occurs.
const MinExactRedactionBytes = 8

var apiKeyPattern = regexp.MustCompile(`plk_[A-Za-z0-9_-]+`)

// Redactor removes API keys from text: anything shaped like a Plaky key and,
// when built with NewRedactor, the exact configured key whatever its shape.
// The zero value redacts by shape only.
type Redactor struct{ exact *strings.Replacer }

// NewRedactor returns a Redactor that also removes apiKey by exact value, as
// written and as a JSON string escapes it.
func NewRedactor(apiKey string) Redactor {
	if len(apiKey) < MinExactRedactionBytes {
		return Redactor{}
	}
	pairs := []string{apiKey, apiKeyRedactionMarker}
	var escaped strings.Builder
	encoder := json.NewEncoder(&escaped)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(apiKey); err == nil {
		// Encode writes the quoted string and a newline.
		if inner := escaped.String()[1 : escaped.Len()-2]; inner != apiKey {
			pairs = append(pairs, inner, apiKeyRedactionMarker)
		}
	}
	return Redactor{exact: strings.NewReplacer(pairs...)}
}

// Redact replaces the exact key first: a key whose tail lies outside the key
// grammar would otherwise lose only its recognizable head.
func (r Redactor) Redact(s string) string {
	if r.exact != nil {
		s = r.exact.Replace(s)
	}
	return apiKeyPattern.ReplaceAllString(s, apiKeyRedactionMarker)
}

// SafeErrorText redacts s, escapes control characters and bounds the result.
// Redaction runs before the bound, so a cut never leaves part of a key.
func (r Redactor) SafeErrorText(s string) string {
	safe := r.Redact(s)
	var out strings.Builder
	out.Grow(minInt(len(safe), MaxErrorDisplayBytes))
	for _, r := range safe {
		encoded := string(r)
		if r <= 0x1f || (r >= 0x7f && r <= 0x9f) {
			encoded = fmt.Sprintf("\\u%04X", r)
		}
		if !utf8.ValidString(encoded) || out.Len()+len(encoded) > MaxErrorDisplayBytes {
			if out.Len()+len("…") <= MaxErrorDisplayBytes {
				out.WriteString("…")
			}
			break
		}
		out.WriteString(encoded)
	}
	return out.String()
}

// RedactSecrets redacts by key shape. Text that may carry the configured key
// goes through the client's Redactor instead.
func RedactSecrets(s string) string { return Redactor{}.Redact(s) }

func SafeErrorText(s string) string { return Redactor{}.SafeErrorText(s) }

func minInt(left, right int) int {
	if left < right {
		return left
	}
	return right
}

type APIError struct {
	Status       int
	Message      string
	RequestID    string
	Body         []byte
	RetryAfterMs *int64
	cause        error
}

func (e *APIError) Unwrap() error { return e.cause }

// responseFailure marks a response that arrived but could not be decoded or
// did not have the documented shape. It adds no text to the wrapped error.
type responseFailure struct{ error }

func (e *responseFailure) Unwrap() error { return e.error }

// IsRequestFailure reports whether err came from the HTTP exchange itself: an
// error status, a transport failure, or an unreadable or malformed response.
// Errors raised before a request is built, such as invalid input, are not.
func IsRequestFailure(err error) bool {
	var (
		api        *APIError
		decode     *DecodeError
		unexpected *UnexpectedStatusError
		transport  *transportFailure
		response   *responseFailure
	)
	return errors.As(err, &api) || errors.As(err, &decode) || errors.As(err, &unexpected) ||
		errors.As(err, &transport) || errors.As(err, &response)
}

func maskedRequestID(id string) string {
	if id == "" {
		return ""
	}
	return "[REDACTED]"
}

type DecodeError struct {
	Status    int
	RequestID string
	Message   string
}

func (e *DecodeError) Error() string {
	return formatStatusError(e.Status, e.RequestID, e.Message)
}

type UnexpectedStatusError struct {
	Status    int
	RequestID string
	sensitive bool
}

func (e *UnexpectedStatusError) Error() string {
	if e.sensitive {
		return formatStatusError(e.Status, e.RequestID, downloadFailed)
	}
	return formatStatusError(e.Status, e.RequestID, "ambiguous write outcome: unexpected HTTP status")
}

func (e *APIError) Error() string {
	return formatStatusError(e.Status, e.RequestID, e.Message)
}

func formatStatusError(status int, requestID, message string) string {
	if requestID != "" {
		return fmt.Sprintf("plaky API error (status=%d, request=%s): %s", status, requestID, message)
	}
	return fmt.Sprintf("plaky API error (status=%d): %s", status, message)
}

func (r Redactor) decodeError(status int, body []byte, header http.Header) *APIError {
	redacted := r.Redact(string(body))
	return &APIError{Status: status, Message: redacted, RequestID: r.Redact(header.Get("X-Request-ID")), RetryAfterMs: parseRetryAfter(header.Get("Retry-After"), time.Now()), Body: []byte(redacted)}
}

func parseRetryAfter(raw string, now time.Time) *int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var ms int64
	if strings.Trim(raw, "0123456789") == "" {
		seconds, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return nil
		}
		ms = min(seconds, 60) * 1000
	} else {
		deadline, err := http.ParseTime(raw)
		if err != nil {
			return nil
		}
		ms = min(int64(60000), max(int64(0), deadline.Sub(now).Milliseconds()))
	}
	return &ms
}
