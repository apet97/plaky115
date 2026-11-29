package cli

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
)

func FormatError(err error) string {
	if err == nil {
		return ""
	}
	return plakysdk.SafeErrorText(err.Error())
}

func PrintError(w io.Writer, err error, asJSON bool) {
	if err == nil {
		return
	}
	if asJSON {
		printErrorJSON(w, err, false, false)
		return
	}
	fmt.Fprintln(w, FormatError(err))
}

// printErrorJSON writes the error envelope. writeSent and uncertain describe
// the single write of the failed command: once it was handed to the HTTP
// client the envelope states attempted and whether it may have been applied.
func printErrorJSON(w io.Writer, err error, writeSent, uncertain bool) {
	envelope := map[string]any{"message": FormatError(err)}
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
			envelope["requestId"] = plakysdk.SafeErrorText(apiErr.RequestID)
		}
		// The API's own error fields. The client has already removed the
		// configured key from them.
		if apiErr.Code != nil {
			envelope["code"] = *apiErr.Code
		}
		if apiErr.Label != "" {
			envelope["label"] = plakysdk.SafeErrorText(apiErr.Label)
		}
		if len(apiErr.Violations) > 0 {
			violations := make([]plakysdk.Violation, len(apiErr.Violations))
			for index, violation := range apiErr.Violations {
				violations[index] = plakysdk.Violation{
					FieldName: plakysdk.SafeErrorText(violation.FieldName),
					Message:   plakysdk.SafeErrorText(violation.Message),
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
			envelope["requestId"] = plakysdk.SafeErrorText(decodeErr.RequestID)
		}
	}
	var unexpected *plakysdk.UnexpectedStatusError
	if errors.As(err, &unexpected) {
		envelope["category"] = "ambiguous"
		envelope["status"] = unexpected.Status
		envelope["attempted"] = true
		envelope["mayHaveCommitted"] = true
		if unexpected.RequestID != "" {
			envelope["requestId"] = plakysdk.SafeErrorText(unexpected.RequestID)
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
		envelope["mayHaveCommitted"] = partial.Unconfirmed > 0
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
