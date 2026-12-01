package cli

import (
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

type scalarFlag struct {
	command []string
	label   string
	name    string
	kind    string
	flag    *pflag.Flag
}

func scalarFlags(t *testing.T) []scalarFlag {
	t.Helper()
	root, _, err := newRootCommand(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var found []scalarFlag
	var walk func(*cobra.Command)
	walk = func(cmd *cobra.Command) {
		command := strings.Fields(strings.TrimPrefix(cmd.CommandPath(), "plaky115"))
		label := strings.Join(command, " ")
		if cmd == root {
			command, label = []string{"doctor"}, "(every command)"
		}
		cmd.LocalFlags().VisitAll(func(flag *pflag.Flag) {
			if _, repeated := flag.Value.(pflag.SliceValue); repeated || flag.Value.Type() == "bool" {
				return
			}
			found = append(found, scalarFlag{command: command, label: label + " --" + flag.Name, name: flag.Name, kind: flag.Value.Type(), flag: flag})
		})
		for _, child := range cmd.Commands() {
			walk(child)
		}
	}
	walk(root)
	slices.SortFunc(found, func(a, b scalarFlag) int { return strings.Compare(a.label, b.label) })
	return found
}

func TestAnEmptyValueOfAStringFlagIsRefused(t *testing.T) {
	names := map[string]int{}
	for _, entry := range scalarFlags(t) {
		switch entry.kind {
		case "string":
		case "int", "int64":
			continue
		default:
			t.Fatalf("%s has the flag type %s: state here what its zero value does", entry.label, entry.kind)
		}
		if entry.flag.Annotations[plakydx.EmptyValueAllowed] != nil {
			t.Fatalf("%s admits an empty value: state here what the empty value sends", entry.label)
		}
		names[entry.name]++
		t.Run(entry.label, func(t *testing.T) {
			code, out, rec := runMalformed(t, "", append(slices.Clone(entry.command), "--"+entry.name, "")...)
			if code != ExitError || rec.calls.Load() != 0 || !strings.HasSuffix(out, "--"+entry.name+": an empty value is not allowed") {
				t.Fatalf("exit %d, %d request(s), output %q", code, rec.calls.Load(), out)
			}
		})
	}
	want := []string{
		"api-key", "board-id", "body", "color", "comment-id", "content-type", "csv-safety", "file", "filename", "format",
		"idempotency-key", "item-comment-id", "item-field-key", "item-file-id", "item-group-id", "item-id", "query", "ranking",
		"server-url", "space-id", "status", "subitems-behaviour", "team-id", "text", "timeout", "title", "type", "user-agent",
	}
	if got := slices.Sorted(maps.Keys(names)); !slices.Equal(got, want) {
		t.Fatalf("string flags = %q, want %q: state the new flag here", got, want)
	}
}

func TestAnEmptyStringFlagNoLongerStandsForNotGiven(t *testing.T) {
	upload := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(upload, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	board := []string{"--space-id", "1", "--board-id", "2"}
	item := append(slices.Clone(board), "--item-id", "3")
	command := func(path string, more ...[]string) []string {
		return slices.Concat(append([][]string{strings.Fields(path)}, more...)...)
	}
	group := command("item-groups-create", board, []string{"--title", "x", "--color", "#123456"})
	for name, test := range map[string]struct {
		valid []string
		flag  string
	}{
		"a group created at the default ranking":   {group, "ranking"},
		"a group created without the header":       {group, "idempotency-key"},
		"an item moved without the header":         {command("items-move-to-group", item, []string{"--item-group-id", "4"}), "idempotency-key"},
		"subscriptions replaced without it":        {command("items-override-subscriptions", item, []string{"--user-id", "5", "--confirm"}), "idempotency-key"},
		"a raw create without the header":          {command("raw create-item", board, []string{"--body", `{"title":"x"}`}), "idempotency-key"},
		"a file uploaded under its path's name":    {command("item-files-upload", item, []string{"--file", upload}), "filename"},
		"a file uploaded as application/octet":     {command("item-files-upload", item, []string{"--file", upload}), "content-type"},
		"a file uploaded without the header":       {command("item-files-upload", item, []string{"--file", upload}), "idempotency-key"},
		"a raw upload under its path's name":       {command("raw upload-item-file", item, []string{"--file", upload}), "filename"},
		"a raw upload as application/octet-stream": {command("raw upload-item-file", item, []string{"--file", upload}), "content-type"},
		"a search that matches every space":        {command("find --type space"), "query"},
		"a space search with a space ID":           {command("find --type space --query x"), "space-id"},
		"a board search with a board ID":           {command("find --type board --query x --space-id 1"), "board-id"},
		"the public API as the server":             {command("doctor"), "server-url"},
		"the default timeout":                      {command("doctor"), "timeout"},
		"the CLI's own User-Agent":                 {command("doctor"), "user-agent"},
		"no configured key":                        {command("doctor"), "api-key"},
	} {
		t.Run(name, func(t *testing.T) {
			if test.flag != "query" {
				if code, out, _ := runMalformed(t, "", test.valid...); code != 0 {
					t.Fatalf("the command without --%s: exit %d, output %q", test.flag, code, out)
				}
			}
			code, out, rec := runMalformed(t, "", append(slices.Clone(test.valid), "--"+test.flag, "")...)
			if code != ExitError || rec.calls.Load() != 0 || !strings.HasSuffix(out, "--"+test.flag+": an empty value is not allowed") {
				t.Fatalf("exit %d, %d request(s), output %q", code, rec.calls.Load(), out)
			}
		})
	}
}

func TestAZeroGivenToAnIntegerFlagIsRefusedSentOrTheDefault(t *testing.T) {
	const refused, isDefault = "refused", "the default"
	sent := func(parameter string) string { return "sent as " + parameter }
	want := map[string]string{
		"(every command) --max-retries":         "no retry",
		"(every command) --requests-per-minute": refused,
		"find --limit":                          refused,
		"find --page":                           refused,
		"find --page-index":                     isDefault,
		"items-export --max-bytes":              refused,
		"items-export --max-items":              refused,
		"items-export --page":                   refused,
		"items-export --page-index":             isDefault,
		"items-export --page-size":              refused,
		"raw list-boards --page":                refused,
		"raw list-boards --page-size":           refused,
		"raw list-item-groups --page":           refused,
		"raw list-item-groups --page-size":      refused,
		"raw list-items --board-view-id":        sent("boardViewId"),
		"raw list-items --page":                 refused,
		"raw list-items --page-size":            refused,
		"raw list-items --parent-id":            sent("parentId"),
		"raw list-spaces --page":                refused,
		"raw list-spaces --page-size":           refused,
		"raw list-subitems --page":              refused,
		"raw list-subitems --page-size":         refused,
		"raw list-teams --page":                 refused,
		"raw list-teams --page-size":            refused,
		"raw list-users --page":                 refused,
		"raw list-users --page-size":            refused,
	}
	valid := map[string][]string{
		"find":                 strings.Fields("--type item --query x --space-id 1 --board-id 2"),
		"items-export":         strings.Fields("--space-id 1 --board-id 2"),
		"raw list-boards":      strings.Fields("--space-id 1"),
		"raw list-item-groups": strings.Fields("--space-id 1 --board-id 2"),
		"raw list-items":       strings.Fields("--space-id 1 --board-id 2"),
		"raw list-subitems":    strings.Fields("--space-id 1 --board-id 2 --item-id 3"),
	}
	var seen []string
	for _, entry := range scalarFlags(t) {
		if entry.kind != "int" && entry.kind != "int64" {
			continue
		}
		seen = append(seen, entry.label)
		outcome, stated := want[entry.label]
		if !stated {
			t.Fatalf("%s is an integer flag: state here what a zero given to it does", entry.label)
		}
		if outcome == "no retry" {
			continue
		}
		t.Run(entry.label, func(t *testing.T) {
			command := entry.command
			if entry.label == "(every command) --requests-per-minute" {
				command = []string{"raw", "get-current-user"}
			}
			args := append(slices.Clone(command), valid[strings.Join(command, " ")]...)
			code, out, without := runMalformed(t, "", args...)
			if code != 0 || without.calls.Load() == 0 || without.query[strings.TrimPrefix(outcome, "sent as ")] != nil {
				t.Fatalf("without --%s: exit %d, %d request(s), query %v, output %q", entry.name, code, without.calls.Load(), without.query, out)
			}
			code, out, given := runMalformed(t, "", append(args, "--"+entry.name, "0")...)
			switch outcome {
			case refused:
				if code != ExitError || given.calls.Load() != 0 || !strings.Contains(out, "--"+entry.name) {
					t.Fatalf("exit %d, %d request(s), output %q", code, given.calls.Load(), out)
				}
			case isDefault:
				if entry.flag.DefValue != "0" || code != 0 || !maps.EqualFunc(given.query, without.query, slices.Equal[[]string]) {
					t.Fatalf("default %q, exit %d, query %v (without the flag %v), output %q", entry.flag.DefValue, code, given.query, without.query, out)
				}
			default:
				parameter := strings.TrimPrefix(outcome, "sent as ")
				if code != 0 || given.calls.Load() != 1 || !slices.Equal(given.query[parameter], []string{"0"}) {
					t.Fatalf("exit %d, %d request(s), query %v, output %q", code, given.calls.Load(), given.query, out)
				}
			}
		})
	}
	if stated := slices.Sorted(maps.Keys(want)); !slices.Equal(seen, stated) {
		t.Fatalf("integer flags = %q, stated %q", seen, stated)
	}

	for _, search := range []string{"--type space", "--type board --space-id 1"} {
		for _, flag := range []string{"page", "limit"} {
			t.Run("find "+search+" --"+flag, func(t *testing.T) {
				args := append([]string{"find", "--query", "x"}, strings.Fields(search)...)
				if code, out, _ := runMalformed(t, "", args...); code != 0 {
					t.Fatalf("without --%s: exit %d, output %q", flag, code, out)
				}
				code, out, rec := runMalformed(t, "", append(args, "--"+flag, "0")...)
				if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, "--"+flag) {
					t.Fatalf("exit %d, %d request(s), output %q", code, rec.calls.Load(), out)
				}
			})
		}
	}
}

func TestMaxRetriesZeroSendsAFailedReadOnce(t *testing.T) {
	for retries, requests := range map[string]int32{"0": 1, "1": 2} {
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			calls.Add(1)
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusServiceUnavailable)
		}))
		root, _, err := newRootCommand(nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		root.SetOut(new(strings.Builder))
		root.SetErr(new(strings.Builder))
		root.SetArgs([]string{"--api-key", "ci-stub", "--server-url", server.URL, "--max-retries", retries, "raw", "get-current-user"})
		err = root.Execute()
		server.Close()
		if code := exitCode(err, false); code != ExitAPI || calls.Load() != requests {
			t.Fatalf("--max-retries %s: exit %d, %d request(s), want %d", retries, code, calls.Load(), requests)
		}
	}
}

func TestAFlagMarkedAsAdmittingAnEmptyValueIsPassedOn(t *testing.T) {
	run := func(mark bool) (string, error) {
		given := "not run"
		cmd := &cobra.Command{Use: "probe", RunE: func(cmd *cobra.Command, _ []string) error {
			given, _ = cmd.Flags().GetString("note")
			return nil
		}}
		cmd.Flags().String("note", "unset", "")
		if mark {
			if err := cmd.Flags().SetAnnotation("note", plakydx.EmptyValueAllowed, []string{"true"}); err != nil {
				t.Fatal(err)
			}
		}
		root, _, err := newRootCommand(nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		root.AddCommand(cmd)
		root.SetArgs([]string{"probe", "--note", ""})
		return given, root.Execute()
	}
	if given, err := run(true); err != nil || given != "" {
		t.Fatalf("marked: the command read %q, error %v", given, err)
	}
	if given, err := run(false); given != "not run" || err == nil || err.Error() != "--note: an empty value is not allowed" {
		t.Fatalf("unmarked: the command read %q, error %v", given, err)
	}
}
