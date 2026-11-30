package cli

import (
	"slices"
	"strings"
	"testing"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

// repeatedFlags lists every flag of every command that takes a list, as
// "command path --flag".
func repeatedFlags(t *testing.T) []string {
	t.Helper()
	root, _, err := newRootCommand(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var found []string
	var walk func(*cobra.Command)
	walk = func(cmd *cobra.Command) {
		cmd.Flags().VisitAll(func(flag *pflag.Flag) {
			if _, repeated := flag.Value.(pflag.SliceValue); repeated {
				found = append(found, strings.TrimPrefix(cmd.CommandPath(), "plaky115 ")+" --"+flag.Name)
			}
		})
		for _, child := range cmd.Commands() {
			walk(child)
		}
	}
	walk(root)
	slices.Sort(found)
	return found
}

// pflag reads a list that holds one empty string back as an empty list, so
// `--user-id "$UNSET"` meant "no users" and `--emails ""` meant "no filter".
// An empty entry is refused on every repeated flag before any request.
func TestAnEmptyEntryOfARepeatedFlagIsRefused(t *testing.T) {
	flags := repeatedFlags(t)
	want := []string{
		"items-create-simple --subscribed-team-id",
		"items-create-simple --subscribed-user-id",
		"items-override-subscriptions --team-id",
		"items-override-subscriptions --user-id",
		"raw get-item --expand",
		"raw get-space --expand",
		"raw list-items --expand",
		"raw list-spaces --expand",
		"raw list-subitems --expand",
		"raw list-users --emails",
	}
	if !slices.Equal(flags, want) {
		t.Fatalf("repeated flags = %q, want %q: state the new flag here", flags, want)
	}
	for _, entry := range flags {
		path, flag, _ := strings.Cut(entry, " --")
		for name, values := range map[string][]string{
			"alone":               {""},
			"after another value": {"1", ""},
			"before another":      {"", "1"},
		} {
			t.Run(entry+" "+name, func(t *testing.T) {
				// Only the list flag is given: the refusal comes before any other check.
				args := strings.Fields(path)
				for _, value := range values {
					args = append(args, "--"+flag, value)
				}
				code, out, rec := runMalformed(t, "", args...)
				if code != ExitError || rec.calls.Load() != 0 || !strings.HasSuffix(out, "--"+flag+": an empty value is not allowed") {
					t.Fatalf("exit %d, %d request(s), output %q", code, rec.calls.Load(), out)
				}
			})
		}
	}
}

// The inputs the empty entry used to stand for, with everything else valid.
func TestAnEmptyListEntryNoLongerStandsForAnEmptyList(t *testing.T) {
	item := []string{"--space-id", "1", "--board-id", "2", "--item-id", "3"}
	for name, args := range map[string][]string{
		"an unfiltered user list":               {"raw", "list-users", "--emails", ""},
		"an unexpanded item list":               {"raw", "list-items", "--space-id", "1", "--board-id", "2", "--expand", ""},
		"an item created with no subscribers":   {"items-create-simple", "--space-id", "1", "--board-id", "2", "--title", "x", "--subscribed-user-id", "", "--dry-run"},
		"a plan that removes every user":        append(append([]string{"items-override-subscriptions"}, item...), "--user-id", "", "--team-id", "7", "--dry-run"),
		"a write that removes every user":       append(append([]string{"items-override-subscriptions"}, item...), "--user-id", "", "--team-id", "7", "--confirm"),
		"a write that removes every subscriber": append(append([]string{"items-override-subscriptions"}, item...), "--user-id", "", "--clear", "--confirm"),
	} {
		t.Run(name, func(t *testing.T) {
			code, out, rec := runMalformed(t, "", args...)
			if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, ": an empty value is not allowed") || strings.Contains(out, "dryRun") {
				t.Fatalf("exit %d, %d request(s), output %q", code, rec.calls.Load(), out)
			}
		})
	}

	// A list written with commas is checked entry by entry, as before.
	for _, value := range []string{"space,", ",space", ","} {
		code, out, rec := runMalformed(t, "", "raw", "list-items", "--space-id", "1", "--board-id", "2", "--expand", value)
		if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, "invalid expand") {
			t.Fatalf("--expand %q: exit %d, %d request(s), output %q", value, code, rec.calls.Load(), out)
		}
	}
}
