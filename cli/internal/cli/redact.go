package cli

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
)

// FormatError and PrintError redact by key shape. A command and RunContext use
// the errorPrinter of their run, which also knows the configured key.
func FormatError(err error) string { return errorPrinter{}.format(err) }

func PrintError(w io.Writer, err error, asJSON bool) {
	if err == nil {
		return
	}
	if asJSON {
		errorPrinter{}.printJSON(w, err, false, false)
		return
	}
	fmt.Fprintln(w, FormatError(err))
}

// errorPrinter presents errors with the configured key removed. The client
// removes it from what a response contributes; an error the CLI builds itself
// can quote it too, from the caller's input or from a response.
type errorPrinter struct{ redactor plakysdk.Redactor }

func (p errorPrinter) format(err error) string {
	if err == nil {
		return ""
	}
	return p.redactor.SafeErrorText(err.Error())
}

// printJSON writes the error envelope. writeSent and uncertain describe the
// single write of the failed command: once it was handed to the HTTP client the
// envelope states attempted and whether it may have been applied.
func (p errorPrinter) printJSON(w io.Writer, err error, writeSent, uncertain bool) {
	envelope := map[string]any{"message": p.format(err)}
	if writeSent {
		envelope["attempted"] = true
		envelope["mayHaveCommitted"] = uncertain
	}
	var apiErr *plakysdk.APIError
	if errors.As(err, &apiErr) {
		envelope["category"] = "api"
		envelope["status"] = apiErr.Status
		if apiErr.RetryAfterMs != nil {
			envelope["retryAfterMs"] = *apiErr.RetryAfterMs
		}
		if apiErr.RequestID != "" {
			envelope["requestId"] = p.redactor.SafeErrorText(apiErr.RequestID)
		}
		// The API's own error fields.
		if apiErr.Code != nil {
			envelope["code"] = *apiErr.Code
		}
		if apiErr.Label != "" {
			envelope["label"] = p.redactor.SafeErrorText(apiErr.Label)
		}
		if len(apiErr.Violations) > 0 {
			violations := make([]plakysdk.Violation, len(apiErr.Violations))
			for index, violation := range apiErr.Violations {
				violations[index] = plakysdk.Violation{
					FieldName: p.redactor.SafeErrorText(violation.FieldName),
					Message:   p.redactor.SafeErrorText(violation.Message),
				}
			}
			envelope["violations"] = violations
		}
	}
	var decodeErr *plakysdk.DecodeError
	if errors.As(err, &decodeErr) {
		envelope["category"] = "decode"
		envelope["status"] = decodeErr.Status
		if decodeErr.RequestID != "" {
			envelope["requestId"] = p.redactor.SafeErrorText(decodeErr.RequestID)
		}
	}
	var unexpected *plakysdk.UnexpectedStatusError
	if errors.As(err, &unexpected) {
		envelope["category"] = "ambiguous"
		envelope["status"] = unexpected.Status
		envelope["attempted"] = true
		envelope["mayHaveCommitted"] = true
		if unexpected.RequestID != "" {
			envelope["requestId"] = p.redactor.SafeErrorText(unexpected.RequestID)
		}
	}
	var schema *csvSchemaChangeError
	if errors.As(err, &schema) {
		envelope["category"] = "schema-change"
		envelope["continuation"] = map[string]int{"page": schema.Page, "index": schema.Index}
	}
	var partial *PartialBatchError
	if errors.As(err, &partial) {
		envelope["category"] = "partial"
		envelope["incomplete"] = partial.Incomplete
		envelope["total"] = partial.Total
		// Derived from the report rows: whether any entry's write was sent,
		// and whether any sent entry has no confirmed outcome.
		envelope["attempted"] = partial.Attempted > 0
		envelope["mayHaveCommitted"] = partial.uncertain()
	}
	var truncated *exportTruncatedError
	if errors.As(err, &truncated) {
		envelope["category"] = "truncated"
		envelope["continuation"] = map[string]int{"page": truncated.Page, "index": truncated.Index}
	}
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(map[string]any{"error": envelope})
}
