package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
)

func Run(args []string, stdout, stderr io.Writer) int {
	return RunContext(context.Background(), args, stdout, stderr)
}

func RunContext(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	var writeSent atomic.Bool
	root, printer, err := newRootCommand(args, func() { writeSent.Store(true) })
	if err != nil {
		PrintError(stderr, err, false)
		return ExitError
	}
	root.SetArgs(args)
	out := &pipeWriter{Writer: stdout}
	root.SetOut(out)
	root.SetErr(stderr)
	if err := root.ExecuteContext(ctx); err != nil {
		asJSON, _ := root.PersistentFlags().GetBool("json")
		if !root.PersistentFlags().Changed("json") {
			asJSON = jsonRequested(args)
		}
		sent := writeSent.Load()
		uncertain := sent && !definiteRejection(err)
		var partial *PartialBatchError
		if out.closed && !sent && !errors.As(err, &partial) {
			return ExitClosedPipe
		}
		if asJSON {
			printer().printJSON(stderr, err, sent, uncertain)
		} else {
			fmt.Fprintln(stderr, printer().format(err))
		}
		return exitCode(err, uncertain)
	}
	if out.closed && !writeSent.Load() {
		return ExitClosedPipe
	}
	return 0
}

type pipeWriter struct {
	io.Writer
	closed bool
}

func (w *pipeWriter) Write(data []byte) (int, error) {
	n, err := w.Writer.Write(data)
	if errors.Is(err, syscall.EPIPE) {
		w.closed = true
	}
	return n, err
}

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
