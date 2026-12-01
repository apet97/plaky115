package cli

import (
	"errors"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
)

const (
	ExitError          = 1
	ExitAPI            = 3
	ExitUncertainWrite = 4
	ExitClosedPipe     = 141
)

func definiteRejection(err error) bool {
	var apiErr *plakysdk.APIError
	return errors.As(err, &apiErr) && apiErr.Status >= 400 && apiErr.Status < 500 && apiErr.Status != 408 && apiErr.Status != 429
}

func exitCode(err error, uncertainWrite bool) int {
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
