package plakysdk

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	downloadFailed        = "item file download failed"
	apiKeyRedactionMarker = "[REDACTED_PLAKY_API_KEY]"
	MaxErrorDisplayBytes  = 4 * 1024
)

// MinExactRedactionLength is the shortest configured API key, in UTF-16 code
// units, that is redacted by exact value. A shorter value is too likely to be
// ordinary text.
const MinExactRedactionLength = 8

var apiKeyPattern = regexp.MustCompile(`plk_[A-Za-z0-9_-]+`)

// Redactor removes API keys from text: anything shaped like a Plaky key and,
// when built with NewRedactor, the exact configured key whatever its shape.
// The zero value redacts by shape only.
//
// The rule is the TypeScript SDK's (sdk/src/runtime/internal/secrets.ts), and
// test/fixtures/security/plaky-configured-key-cases.json holds both to it.
type Redactor struct {
	// forms are the spellings of the configured keys to replace, longest first.
	forms []string
}

// NewRedactor returns a Redactor that also removes apiKey by exact value. The
// key is trimmed first: an HTTP client sends it without surrounding whitespace.
// A key that is too short, that is part of the marker, or that the key pattern
// already covers in full adds nothing and is not remembered.
func NewRedactor(apiKeys ...string) Redactor {
	var forms []string
	for _, apiKey := range apiKeys {
		key := strings.TrimFunc(apiKey, isECMAScriptWhitespace)
		if len(utf16.Encode([]rune(key))) < MinExactRedactionLength ||
			strings.Contains(apiKeyRedactionMarker, key) ||
			apiKeyPattern.ReplaceAllString(key, "") == "" {
			continue
		}
		for _, form := range []string{jsonStringEscape(key), key} {
			if !slices.Contains(forms, form) {
				forms = append(forms, form)
			}
		}
	}
	// A key that contains another one is replaced whole.
	slices.SortStableFunc(forms, func(a, b string) int { return len(b) - len(a) })
	return Redactor{forms: forms}
}

// isECMAScriptWhitespace reports what String.prototype.trim removes: the
// WhiteSpace and LineTerminator code points. It differs from unicode.IsSpace,
// which takes U+0085 and leaves U+FEFF.
func isECMAScriptWhitespace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', 0xFEFF, 0x2028, 0x2029:
		return true
	}
	return unicode.Is(unicode.Zs, r)
}

// jsonStringEscape spells s as JSON.stringify does inside the quotes: only the
// quote, the backslash and the C0 controls are escaped. encoding/json also
// escapes U+2028 and U+2029, which would be a spelling the SDK does not match.
func jsonStringEscape(s string) string {
	var out strings.Builder
	for _, r := range s {
		switch r {
		case '"', '\\':
			out.WriteByte('\\')
			out.WriteRune(r)
		case '\b':
			out.WriteString(`\b`)
		case '\f':
			out.WriteString(`\f`)
		case '\n':
			out.WriteString(`\n`)
		case '\r':
			out.WriteString(`\r`)
		case '\t':
			out.WriteString(`\t`)
		default:
			if r < 0x20 {
				fmt.Fprintf(&out, `\u%04x`, r)
			} else {
				out.WriteRune(r)
			}
		}
	}
	return out.String()
}

// Redact replaces the configured key in each spelling, then anything shaped
// like a key. The exact value goes first: a key whose tail lies outside the
// key grammar would otherwise lose only its recognizable head.
func (r Redactor) Redact(s string) string {
	for _, form := range r.forms {
		s = strings.ReplaceAll(s, form, apiKeyRedactionMarker)
	}
	return apiKeyPattern.ReplaceAllString(s, apiKeyRedactionMarker)
}

// RedactToken returns the marker when s as a whole is the configured key, and s
// itself otherwise: an ID that merely contains a digits-only key is not the key.
func (r Redactor) RedactToken(s string) string {
	if slices.Contains(r.forms, s) {
		return apiKeyRedactionMarker
	}
	return s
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

// redactedError replaces the text of an error that carries a key. The error it
// wraps stays reachable for errors.Is and errors.As.
type redactedError struct {
	text  string
	cause error
}

func (e *redactedError) Error() string { return e.text }
func (e *redactedError) Unwrap() error { return e.cause }

// redactError returns err unless its text carries a key. A transport error can
// quote what the peer sent, such as a malformed status line.
func (r Redactor) redactError(err error) error {
	if err == nil {
		return nil
	}
	text := err.Error()
	if redacted := r.Redact(text); redacted != text {
		return &redactedError{text: redacted, cause: err}
	}
	return err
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

// MaxErrorViolations bounds the violations kept from one error body.
const MaxErrorViolations = 100

// Violation is one entry of a validation error body.
type Violation struct {
	FieldName string `json:"fieldName"`
	Message   string `json:"message"`
}

// APIError is an HTTP error status. Code, Label and Violations are the API's
// numeric errorCode, its errorLabel and its violations when the body states
// them. All text is redacted.
//
// Message is the response body as redacted text. It is not a JSON document: a
// configured key made of digits is also replaced inside a number. Read the
// structured fields, which are decoded from the body before redaction.
type APIError struct {
	Status       int
	Message      string
	RequestID    string
	RetryAfterMs *int64
	Code         *int64
	Label        string
	Violations   []Violation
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
	apiErr := &APIError{Status: status, Message: r.Redact(string(body)), RequestID: r.Redact(header.Get("X-Request-ID")), RetryAfterMs: parseRetryAfter(header.Get("Retry-After"), time.Now())}
	r.readProblem(body, apiErr)
	return apiErr
}

// readProblem fills Code, Label and Violations from the two error bodies that
// state them: the domain shape {errorCode, errorLabel, message, status} and the
// validation shape {errorCode, errorLabel, violations}. An RFC 7807 body states
// none. Each string is redacted after decoding, because a JSON escape can spell
// a key the raw text does not show.
func (r Redactor) readProblem(body []byte, apiErr *APIError) {
	var members map[string]json.RawMessage
	if json.Unmarshal(body, &members) != nil {
		return
	}
	// The raw member is the number literal itself; a quoted or fractional
	// code does not parse.
	if code, err := strconv.ParseInt(string(members["errorCode"]), 10, 64); err == nil {
		apiErr.Code = &code
	}
	var label string
	if json.Unmarshal(members["errorLabel"], &label) == nil {
		apiErr.Label = r.Redact(label)
	}
	var entries []json.RawMessage
	if json.Unmarshal(members["violations"], &entries) != nil {
		return
	}
	for _, entry := range entries[:min(len(entries), MaxErrorViolations)] {
		var fields map[string]json.RawMessage
		if json.Unmarshal(entry, &fields) != nil {
			continue
		}
		// A member of another type leaves its string empty.
		var violation Violation
		_ = json.Unmarshal(fields["fieldName"], &violation.FieldName)
		_ = json.Unmarshal(fields["message"], &violation.Message)
		if violation != (Violation{}) {
			apiErr.Violations = append(apiErr.Violations, Violation{FieldName: r.Redact(violation.FieldName), Message: r.Redact(violation.Message)})
		}
	}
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
