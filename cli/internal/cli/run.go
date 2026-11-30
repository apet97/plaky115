package cli

import (
	"context"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync/atomic"
)

func Run(args []string, stdout, stderr io.Writer) int {
	return RunContext(context.Background(), args, stdout, stderr)
}

func RunContext(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	var writeSent atomic.Bool
	root, printer, err := newRootCommand(func() { writeSent.Store(true) })
	if err != nil {
		PrintError(stderr, err, false)
		return ExitError
	}
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)
	if err := root.ExecuteContext(ctx); err != nil {
		asJSON, _ := root.PersistentFlags().GetBool("json")
		if !root.PersistentFlags().Changed("json") {
			asJSON = jsonRequested(args)
		}
		sent := writeSent.Load()
		uncertain := sent && !definiteRejection(err)
		if asJSON {
			printer().printJSON(stderr, err, sent, uncertain)
		} else {
			fmt.Fprintln(stderr, printer().format(err))
		}
		return exitCode(err, uncertain)
	}
	return 0
}

// jsonRequested reports whether argv asks for --json. Cobra returns an unknown
// command or flag before it has applied the flags around it, so the parsed
// value alone would print those errors as text to a caller that asked for JSON.
func jsonRequested(args []string) bool {
	requested := false
	for _, arg := range args {
		if arg == "--" {
			break
		}
		if arg == "--json" {
			requested = true
		} else if value, ok := strings.CutPrefix(arg, "--json="); ok {
			requested, _ = strconv.ParseBool(value)
		}
	}
	return requested
}
