package cli

import (
	"errors"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"testing/iotest"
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

// Once the client has its key nothing reads stdin, whatever the arguments say.
func TestNoErrorReadsStdinForASettledKeyOrAgainstTheFlag(t *testing.T) {
	const key = "fixture-key-abcdef01"
	for _, test := range []struct {
		name    string
		args    []string
		settled bool
		reads   int32
	}{
		{"a settled key", []string{"--api-key-stdin", "doctor"}, true, 0},
		{"the flag says no", []string{"doctor", "--api-key-stdin=false"}, false, 0},
		{"a value spelled like the flag", []string{"--user-agent", "--api-key-stdin", "--api-key-stdin=false", "doctor"}, false, 1},
		{"the flag behind an assigned no", []string{"--api-key-stdin=false", "--bogus", "--api-key-stdin"}, false, 1},
		{"an assigned no that was not parsed", []string{"--bogus", "--api-key-stdin=false"}, false, 0},
		{"no flag", []string{"doctor", key}, false, 0},
		{"a word that is no flag", []string{"api-key-stdin", "doctor"}, false, 0},
		{"the flag", []string{"--api-key-stdin", "doctor"}, false, 1},
		{"the flag that was not parsed", []string{"--bogus", "--api-key-stdin"}, false, 1},
		{"the assigned flag that was not parsed", []string{"--bogus", "--api-key-stdin=T"}, false, 1},
	} {
		root, _, err := newRootCommand(test.args, nil)
		if err != nil {
			t.Fatal(err)
		}
		keys := &keySource{root: root, args: test.args, settled: test.settled}
		input := &heldInput{released: make(chan struct{})}
		root.SetIn(input)
		_ = root.ParseFlags(test.args)
		started := time.Now()
		for range 2 {
			keys.all()
		}
		took, wait := time.Since(started), time.Duration(test.reads)*time.Second
		if reads := input.reads.Load(); reads != test.reads || took < wait || took > wait+2*time.Second {
			t.Errorf("%s: %d reads, want %d, in %s", test.name, reads, test.reads, took)
		}
		close(input.released)
	}
}

// A key that arrived late is read once, however many errors are printed, and no
// argument is taken for it.
func TestALateKeyIsReadOnce(t *testing.T) {
	const key = "fixture-key-abcdef01"
	root, printer, err := newRootCommand([]string{"unknown-command", "--bogus", "--api-key-stdin"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	input := iotest.DataErrReader(strings.NewReader(key + "\n"))
	root.SetIn(input)
	for range 2 {
		if text := printer().format(errors.New("unknown-command about " + key)); text != "unknown-command about [REDACTED_PLAKY_API_KEY]" {
			t.Fatalf("printed %q", text)
		}
		root.SetIn(strings.NewReader("another\n"))
	}
}

// Nothing has been typed at a terminal when an error precedes the read, and an
// argument may be the key.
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
	started := time.Now()
	if text := printer().format(errors.New("about unknown-command")); text != "about [REDACTED_PLAKY_API_KEY]" || time.Since(started) > lateStdinWait {
		t.Fatalf("printed %q in %s", text, time.Since(started))
	}
}
