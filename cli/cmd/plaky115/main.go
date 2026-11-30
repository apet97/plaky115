package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/apet97/plaky115-cli/internal/cli"
)

var (
	version   = "dev"
	buildTime = "unknown"
)

func main() {
	cli.Version = version
	cli.BuildTime = buildTime
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	context.AfterFunc(ctx, stop)
	// Written to a closed pipe, stdout must return an error: a process that the
	// signal ends cannot report the write it sent.
	signal.Ignore(syscall.SIGPIPE)
	code := cli.RunContext(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}
