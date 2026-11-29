package cli

import (
	"context"
	"io"
)

func Run(args []string, stdout, stderr io.Writer) int {
	return RunContext(context.Background(), args, stdout, stderr)
}

func RunContext(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	root, err := NewRootCommand()
	if err != nil {
		PrintError(stderr, err, false)
		return 1
	}
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)
	if err := root.ExecuteContext(ctx); err != nil {
		asJSON, _ := root.PersistentFlags().GetBool("json")
		PrintError(stderr, err, asJSON)
		return 1
	}
	return 0
}
