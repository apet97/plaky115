package plakysdk

import (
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

var apiKeyPattern = regexp.MustCompile(`plk_[A-Za-z0-9_-]+`)

func RedactSecrets(s string) string {
	return apiKeyPattern.ReplaceAllString(s, apiKeyRedactionMarker)
}

func SafeErrorText(s string) string {
	safe := RedactSecrets(s)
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

func decodeError(status int, body []byte, header http.Header) *APIError {
	redacted := RedactSecrets(string(body))
	return &APIError{Status: status, Message: redacted, RequestID: header.Get("X-Request-ID"), RetryAfterMs: parseRetryAfter(header.Get("Retry-After"), time.Now()), Body: []byte(redacted)}
}

func parseRetryAfter(raw string, now time.Time) *int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var ms int64
	if strings.Trim(raw, "0123456789") == "" {
		seconds, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			return nil
		}
		ms = int64(min(seconds, 60)) * 1000
	} else {
		deadline, err := http.ParseTime(raw)
		if err != nil {
			return nil
		}
		ms = min(int64(60000), max(int64(0), deadline.Sub(now).Milliseconds()))
	}
	return &ms
}
