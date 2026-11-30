package cli

import (
	"bytes"
	"io"
	"slices"
	"strings"
	"testing"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

// In --title $UNSET --dry-run the shell removes the unset variable, and pflag
// takes --dry-run as the title. Without a check the preview becomes a write.
// Every flag that takes text refuses the name of every flag of its command.
func TestAFlagGivenAsTheValueOfAnotherFlagIsRefused(t *testing.T) {
	root, _, err := newRootCommand(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	var walk func(*cobra.Command)
	walk = func(cmd *cobra.Command) {
		command := strings.Fields(strings.TrimPrefix(cmd.CommandPath(), "plaky115"))
		if len(command) > 0 && cmd.RunE != nil {
			var text []string
			others := []string{"-h", "--help", "--json=false"}
			cmd.LocalFlags().VisitAll(func(flag *pflag.Flag) {
				if _, repeated := flag.Value.(pflag.SliceValue); repeated || flag.Value.Type() == "string" {
					text = append(text, flag.Name)
				}
				others = append(others, "--"+flag.Name)
			})
			for _, name := range text {
				for _, other := range others {
					code, out, rec := runMalformed(t, "", append(slices.Clone(command), "--"+name, other)...)
					stated, _, _ := strings.Cut(other, "=")
					if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, "--"+name+": the value is the flag "+stated+";") {
						t.Fatalf("%v --%s %s: exit %d, %d request(s), output %q", command, name, other, code, rec.calls.Load(), out)
					}
					checked++
				}
			}
		}
		for _, child := range cmd.Commands() {
			walk(child)
		}
	}
	walk(root)
	if checked < 500 {
		t.Fatalf("only %d pairs were checked", checked)
	}

	// Text that only looks like a flag is text.
	for _, title := range []string{"--", "-", "--dry", "--dry-running", "-x", "---json", "a --json", "--Dry-Run"} {
		code, out, rec := runMalformed(t, "", "items-create-simple", "--space-id", "1", "--board-id", "2", "--title", title)
		if code != 0 || rec.calls.Load() != 1 || !bytes.Contains(rec.rawBody, []byte(`"`+title+`"`)) {
			t.Fatalf("title %q: exit %d, %d request(s), body %q, output %q", title, code, rec.calls.Load(), rec.rawBody, out)
		}
	}
}

// A header value of spaces alone would be sent as an empty header.
func TestABlankHeaderFlagIsRefused(t *testing.T) {
	create := []string{"items-move-to-group", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-group-id", "4"}
	for _, flag := range []string{"--idempotency-key", "--user-agent"} {
		for _, blank := range []string{" ", "   "} {
			for _, dry := range []bool{true, false} {
				args := append(slices.Clone(create), flag, blank)
				if dry {
					args = append(args, "--dry-run")
				}
				code, out, rec := runMalformed(t, "", args...)
				if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, flag+": a blank value is not allowed") {
					t.Fatalf("%s %q: exit %d, %d request(s), output %q", flag, blank, code, rec.calls.Load(), out)
				}
			}
		}
	}
}

// A request refused before it is sent is a local error, for the operation whose
// response is sensitive as for any other.
func TestARequestRefusedBeforeItIsSentIsNotAFailedRequest(t *testing.T) {
	location := []string{"--space-id", "1", "--board-id", "2", "--item-id", "3"}
	for _, command := range [][]string{{"raw", "get-item"}, {"raw", "get-item-file-download", "--item-file-id", "4"}, {"item-files-download-link", "--item-file-id", "4"}} {
		args := append(append([]string{"--user-agent", "a\x01b"}, command...), location...)
		code, out, rec := runMalformed(t, "", args...)
		if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, "request header User-Agent has a control character") {
			t.Fatalf("%v: exit %d, %d request(s), output %q", command, code, rec.calls.Load(), out)
		}
	}
}

// HTTP drops the spaces around a header value, so a padded one could not be sent as given.
func TestAHeaderFlagWithSpacesAroundItIsRefused(t *testing.T) {
	for _, name := range []string{"--idempotency-key", "--user-agent"} {
		values := map[string]string{" a": "spaces around", "a ": "spaces around", " ": "blank value", "a b": ""}
		if name == "--user-agent" {
			values["a\t"], values["\ta"], values["\t"], values["a\tb"] = "spaces around", "spaces around", "blank value", ""
		}
		for value, want := range values {
			root, _, err := newRootCommand(nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			root.SetOut(io.Discard)
			root.SetArgs([]string{"items-move-to-group", "--space-id", "1", "--board-id", "1", "--item-id", "1", "--item-group-id", "1", "--dry-run", name, value})
			err = root.Execute()
			if (err == nil) != (want == "") || err != nil && !strings.Contains(err.Error(), want) {
				t.Errorf("%s %q: %v", name, value, err)
			}
		}
	}
}
