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
	// ExitAPI means the HTTP exchange failed and no write is left in doubt. For
	// a bulk update: the API rejected at least one entry and every sent entry
	// has a confirmed outcome.
	ExitAPI = 3
	// ExitUncertainWrite means a write was sent without a confirmed outcome. For
	// a bulk update: at least one entry is ambiguous.
	ExitUncertainWrite = 4
	// ExitClosedPipe means the reader of stdout closed it and no write was sent.
	// It is the status a shell gives a process that SIGPIPE ends.
	ExitClosedPipe = 141
)

// definiteRejection reports whether the API refused the request outright. Only
// a 4xx other than 408 and 429 proves that a dispatched write was not applied.
func definiteRejection(err error) bool {
	var apiErr *plakysdk.APIError
	return errors.As(err, &apiErr) && apiErr.Status >= 400 && apiErr.Status < 500 && apiErr.Status != 408 && apiErr.Status != 429
}

func exitCode(err error, uncertainWrite bool) int {
	// A bulk update reports the worst outcome among its entries, by the rule a
	// single write follows: unconfirmed, then rejected, then not sent.
	var partial *PartialBatchError
	if errors.As(err, &partial) {
		switch {
		case partial.uncertain():
			return ExitUncertainWrite
		case partial.Rejected > 0:
			return ExitAPI
		default:
			return ExitError
		}
	}
	switch {
	case err == nil:
		return 0
	case uncertainWrite:
		return ExitUncertainWrite
	case plakysdk.IsRequestFailure(err):
		return ExitAPI
	default:
		return ExitError
	}
}
