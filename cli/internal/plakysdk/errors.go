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

const MinExactRedactionLength = 8

var apiKeyPattern = regexp.MustCompile(`plk_[A-Za-z0-9_-]+`)

type Redactor struct {
	forms []string
}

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
	slices.SortStableFunc(forms, func(a, b string) int { return len(b) - len(a) })
	return Redactor{forms: forms}
}

func isECMAScriptWhitespace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', 0xFEFF, 0x2028, 0x2029:
		return true
	}
	return unicode.Is(unicode.Zs, r)
}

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

func (r Redactor) Redact(s string) string {
	for _, form := range r.forms {
		s = strings.ReplaceAll(s, form, apiKeyRedactionMarker)
	}
	return apiKeyPattern.ReplaceAllString(s, apiKeyRedactionMarker)
}

func (r Redactor) RedactToken(s string) string {
	if slices.Contains(r.forms, s) {
		return apiKeyRedactionMarker
	}
	return s
}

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

type redactedError struct {
	text  string
	cause error
}

func (e *redactedError) Error() string { return e.text }
func (e *redactedError) Unwrap() error { return e.cause }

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

func RedactSecrets(s string) string { return Redactor{}.Redact(s) }

func SafeErrorText(s string) string { return Redactor{}.SafeErrorText(s) }

func minInt(left, right int) int {
	if left < right {
		return left
	}
	return right
}

const MaxErrorViolations = 100

type Violation struct {
	FieldName string `json:"fieldName"`
	Message   string `json:"message"`
}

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

type responseFailure struct{ error }

func (e *responseFailure) Unwrap() error { return e.error }

func ResponseFailure(format string, args ...any) error {
	return &responseFailure{fmt.Errorf(format, args...)}
}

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

func (r Redactor) readProblem(body []byte, apiErr *APIError) {
	var members map[string]json.RawMessage
	if json.Unmarshal(body, &members) != nil {
		return
	}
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
