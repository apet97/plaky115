package cli

import (
	"errors"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
)

// Process exit statuses. cli/README.md documents them for script authors.
const (
	// ExitError covers usage, validation, configuration, and local I/O errors,
	// cancellation, and an export stopped by a cap.
	ExitError = 1
	// ExitAPI means the HTTP exchange failed and no write is left in doubt.
	ExitAPI = 3
	// ExitUncertainWrite means a write was sent without a confirmed outcome, or
	// a bulk update stopped after sending at least one write.
	ExitUncertainWrite = 4
)

// definiteRejection reports whether the API refused the request outright. Only
// a 4xx other than 408 and 429 proves that a dispatched write was not applied.
func definiteRejection(err error) bool {
	var apiErr *plakysdk.APIError
	return errors.As(err, &apiErr) && apiErr.Status >= 400 && apiErr.Status < 500 && apiErr.Status != 408 && apiErr.Status != 429
}

func exitCode(err error, uncertainWrite bool) int {
	var partial *PartialBatchError
	switch {
	case err == nil:
		return 0
	case uncertainWrite, errors.As(err, &partial) && partial.Attempted > 0:
		return ExitUncertainWrite
	case plakysdk.IsRequestFailure(err):
		return ExitAPI
	default:
		return ExitError
	}
}
