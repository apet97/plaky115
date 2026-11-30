package cli

import (
	"errors"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// heldInput blocks every read until it is released, and counts them.
type heldInput struct {
	reads    atomic.Int32
	released chan struct{}
}

func (h *heldInput) Read([]byte) (int, error) {
	h.reads.Add(1)
	<-h.released
	return 0, errors.New("released")
}

// Once a write was sent nothing reads stdin, whatever the arguments say.
func TestNoErrorReadsStdinAfterAWriteOrAgainstTheFlag(t *testing.T) {
	const key = "fixture-key-abcdef01"
	for _, test := range []struct {
		name      string
		args      []string
		writeSent bool
		reads     int32
	}{
		{"after a write", []string{"--api-key-stdin", "doctor"}, true, 0},
		{"the flag says no", []string{"doctor", "--api-key-stdin=false"}, false, 0},
		{"the flag says no and a value says yes", []string{"--user-agent", "--api-key-stdin", "--api-key-stdin=false", "doctor"}, false, 0},
		{"an assigned no that was not parsed", []string{"--bogus", "--api-key-stdin=false"}, false, 0},
		{"no flag", []string{"doctor", key}, false, 0},
		{"a word that is no flag", []string{"api-key-stdin", "doctor"}, false, 0},
		{"the flag", []string{"--api-key-stdin", "doctor"}, false, 1},
		{"the flag that was not parsed", []string{"--bogus", "--api-key-stdin"}, false, 1},
		{"the assigned flag that was not parsed", []string{"--bogus", "--api-key-stdin=T"}, false, 1},
	} {
		root, printer, err := newRootCommand(test.args, nil)
		if err != nil {
			t.Fatal(err)
		}
		input := &heldInput{released: make(chan struct{})}
		root.SetIn(input)
		_ = root.ParseFlags(test.args)
		started := time.Now()
		for range 2 {
			printer(test.writeSent)
		}
		if reads := input.reads.Load(); reads != test.reads || time.Since(started) > 10*time.Second {
			t.Errorf("%s: %d reads, want %d, in %s", test.name, reads, test.reads, time.Since(started))
		}
		close(input.released)
	}
}

// Nothing has been typed at a terminal when an error precedes the read.
func TestNoErrorWaitsForATerminal(t *testing.T) {
	terminal, err := os.OpenFile("/dev/ptmx", os.O_RDWR, 0)
	if err != nil {
		t.Skip("no terminal to open: ", err)
	}
	defer terminal.Close()
	args := []string{"unknown-command", "--api-key-stdin"}
	root, printer, err := newRootCommand(args, nil)
	if err != nil {
		t.Fatal(err)
	}
	root.SetIn(terminal)
	if text := printer(false).format(errors.New("unknown-command")); !strings.Contains(text, "unknown-command") {
		t.Fatalf("printed %q", text)
	}
}
