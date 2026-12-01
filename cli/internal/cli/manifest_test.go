package cli

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

const bodyOfEveryOperation = `{"title":"x","color":"#123456","ranking":"m","text":"x","reactions":[],"itemGroupId":4,"userIds":[],"teamIds":[],"value":1,"name":"n"}`

var sufficientExtras = map[string][][]string{
	"doctor":                       {{"--check"}},
	"find":                         {{}, {"--type", "board", "--space-id", "1"}, {"--type", "item", "--space-id", "1", "--board-id", "2"}},
	"item-groups-archive":          {{"--confirm"}},
	"items-export":                 {{}, {"--format", "csv"}},
	"items-override-subscriptions": {{"--clear", "--confirm"}},
}

func decodeOutput(t *testing.T, into any, args ...string) {
	t.Helper()
	out, err := executeRoot(t, args...)
	if err != nil {
		t.Fatal(err)
	}
	decoder := json.NewDecoder(strings.NewReader(out))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(into); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
}

func manifest(t *testing.T) (commandList, []commandDetail) {
	t.Helper()
	var list commandList
	decodeOutput(t, &list, "commands")
	var details []commandDetail
	for _, command := range list.Commands {
		var detail commandDetail
		decodeOutput(t, &detail, append([]string{"commands"}, strings.Fields(command.Command)...)...)
		details = append(details, detail)
	}
	return list, details
}

func requiredArguments(t *testing.T, detail commandDetail) map[string]string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "input")
	if err := os.WriteFile(path, []byte(`{"spaceId":1,"boardId":2,"itemId":3,"body":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	values := map[string]string{}
	for _, flag := range detail.Flags {
		switch {
		case !flag.Required:
		case flag.Type == "bool":
			values[flag.Name] = "true"
		case len(flag.Values) > 0:
			values[flag.Name] = flag.Values[0]
		case flag.Name == "body":
			values[flag.Name] = bodyOfEveryOperation
		case flag.Name == "file":
			values[flag.Name] = path
		case flag.Name == "color":
			values[flag.Name] = "#123456"
		case strings.HasSuffix(flag.Name, "-id"):
			values[flag.Name] = "1"
		default:
			values[flag.Name] = "x"
		}
	}
	return values
}

func commandLine(detail commandDetail, values map[string]string, more ...string) []string {
	args := strings.Fields(detail.Command)
	for _, name := range slices.Sorted(maps.Keys(values)) {
		args = append(args, "--"+name+"="+values[name])
	}
	return append(args, more...)
}

func operationOf(t *testing.T, method, path string) string {
	t.Helper()
	var found []string
	for id, operation := range plakysdk.Operations {
		pattern := "^" + regexp.MustCompile(`\\\{[^/]+\\\}`).ReplaceAllString(regexp.QuoteMeta(operation.Path), "[0-9x]+") + "$"
		if operation.Method == method && regexp.MustCompile(pattern).MatchString(path) {
			found = append(found, id)
		}
	}
	if len(found) != 1 {
		t.Fatalf("%s %s is %v", method, path, found)
	}
	return found[0]
}

func TestTheManifestNamesEveryCommandAndEachOperationOnce(t *testing.T) {
	list, details := manifest(t)
	var statuses []int
	for _, status := range list.ExitStatuses {
		statuses = append(statuses, status.Status)
	}
	var flags []string
	for _, flag := range list.GlobalFlags {
		flags = append(flags, flag.Name)
	}
	if list.Version != Version || !slices.Equal(statuses, []int{0, ExitError, ExitAPI, ExitUncertainWrite, ExitClosedPipe}) ||
		!slices.Equal(flags, []string{"api-key-stdin", "json", "max-retries", "requests-per-minute", "server-url", "timeout", "user-agent"}) {
		t.Fatalf("%+v", list)
	}
	raw := map[string]string{}
	local := []string{}
	for index, detail := range details {
		operations := []string{}
		for _, operation := range detail.Operations {
			if operation.Operation != plakysdk.Operations[operation.ID] || operation.Method == "" {
				t.Errorf("%s: %+v", detail.Command, operation)
			}
			operations = append(operations, operation.ID)
		}
		if summary := list.Commands[index]; summary.Effect != detail.Effect || summary.Summary == "" || !slices.Equal(summary.Operations, operations) {
			t.Errorf("summary %+v, detail %+v", summary, detail)
		}
		if name, isRaw := strings.CutPrefix(detail.Command, "raw "); isRaw {
			if len(operations) != 1 || raw[operations[0]] != "" {
				t.Fatalf("%s: %v", detail.Command, operations)
			}
			raw[operations[0]] = name
			words := regexp.MustCompile(`[A-Z]`).ReplaceAllStringFunc(operations[0], func(letter string) string { return "-" + strings.ToLower(letter) })
			if name != words {
				t.Errorf("%s calls %s", detail.Command, operations[0])
			}
		}
		if detail.Effect == effectLocal {
			local = append(local, detail.Command)
		}
	}
	if !slices.Equal(slices.Sorted(maps.Keys(raw)), slices.Sorted(maps.Keys(plakysdk.Operations))) {
		t.Errorf("raw commands %v", raw)
	}
	if want := []string{"commands", "completion", "skill"}; !slices.Equal(local, want) {
		t.Errorf("local commands %v", local)
	}
	names := []string{}
	for _, command := range list.Commands {
		if !strings.HasPrefix(command.Command, "raw ") && command.Effect != effectLocal {
			names = append(names, command.Command)
		}
	}
	if !slices.Equal(names, slices.Sorted(maps.Keys(curatedOperations))) {
		t.Errorf("curated commands %v", names)
	}
}

func TestACommandSendsExactlyTheOperationsTheManifestStates(t *testing.T) {
	_, details := manifest(t)
	for _, detail := range details {
		if detail.Effect == effectLocal {
			continue
		}
		t.Run(detail.Command, func(t *testing.T) {
			recorder, _ := rawRecorder(t)
			defer recorder.Close()
			observed := map[string]bool{}
			effect := effectLocal
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				id := operationOf(t, r.Method, r.URL.Path)
				observed[id] = true
				if operation := plakysdk.Operations[id]; effectRank(operation.Effect) > effectRank(effect) {
					effect = operation.Effect
				}
				if id == "listSpaces" {
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"data":[{"id":1,"title":"x"}],"hasMore":false}`))
					return
				}
				recorder.Config.Handler.ServeHTTP(w, r)
			}))
			defer server.Close()
			extras := sufficientExtras[detail.Command]
			if extras == nil {
				extras = [][]string{{}}
			}
			for _, more := range extras {
				var stdout, stderr bytes.Buffer
				args := append([]string{"--server-url", server.URL}, commandLine(detail, requiredArguments(t, detail), more...)...)
				t.Setenv("PLAKY115_API_KEY", "manifest-fixture-key")
				if code := Run(args, &stdout, &stderr); code != 0 {
					t.Fatalf("%q: exit %d, stderr %s", args, code, &stderr)
				}
			}
			declared := []string{}
			for _, operation := range detail.Operations {
				declared = append(declared, operation.ID)
			}
			slices.Sort(declared)
			if got := slices.Sorted(maps.Keys(observed)); !slices.Equal(got, declared) || effect != detail.Effect {
				t.Fatalf("sends %v with effect %s, states %v with effect %s", got, effect, declared, detail.Effect)
			}
		})
	}
}

func TestACommandHasTheStrongestEffectOfItsOperations(t *testing.T) {
	for operations, effect := range map[string]string{
		"": "local", "getItem": "read", "getItem,createItem": "write", "createItem,getItem": "write",
		"deleteItem,createItem": "destructive", "createItem,deleteItem,getItem": "destructive",
	} {
		command := &cobra.Command{Use: "x", Annotations: map[string]string{plakydx.OperationsAnnotation: operations}}
		if got := describeCommand(command).Effect; got != effect {
			t.Errorf("%q has effect %s, want %s", operations, got, effect)
		}
	}
}

func TestTheManifestStatesWhatCanBeRepeatedWhatIsTheDefaultAndWhichArgumentsAreTaken(t *testing.T) {
	list, details := manifest(t)
	repeatable, defaults, arguments := []string{}, map[string]string{}, map[string][]string{}
	for _, detail := range append(details, commandDetail{Command: "(every command)", Flags: list.GlobalFlags}) {
		for _, flag := range detail.Flags {
			name := detail.Command + " --" + flag.Name
			if flag.Repeatable {
				repeatable = append(repeatable, name)
			}
			if flag.Default != "" {
				defaults[name] = flag.Default
			}
		}
		if len(detail.Arguments) > 0 {
			arguments[detail.Command] = detail.Arguments
		}
	}
	slices.Sort(repeatable)
	if want := []string{
		"items-create-simple --subscribed-team-id", "items-create-simple --subscribed-user-id",
		"items-override-subscriptions --team-id", "items-override-subscriptions --user-id",
		"raw get-item --expand", "raw get-space --expand", "raw list-items --expand", "raw list-spaces --expand",
		"raw list-subitems --expand", "raw list-users --emails",
	}; !slices.Equal(repeatable, want) {
		t.Errorf("repeatable %q", repeatable)
	}
	if want := map[string]string{
		"(every command) --max-retries": "2", "doctor --format": "text", "find --limit": "200", "find --page": "1",
		"items-export --csv-safety": "spreadsheet", "items-export --format": "jsonl", "items-export --max-bytes": "16777216",
		"items-export --max-items": "10000", "items-export --page": "1", "items-export --page-size": "200",
	}; !maps.Equal(defaults, want) {
		t.Errorf("defaults %q", defaults)
	}
	if len(arguments) != 1 || !slices.Equal(arguments["completion"], []string{"bash", "zsh", "fish", "powershell"}) {
		t.Errorf("arguments %q", arguments)
	}
}

func TestAFlagTheManifestRequiresIsRequired(t *testing.T) {
	_, details := manifest(t)
	for _, detail := range details {
		for _, name := range slices.Sorted(maps.Keys(requiredArguments(t, detail))) {
			values := requiredArguments(t, detail)
			delete(values, name)
			code, out, rec := runMalformed(t, "", commandLine(detail, values)...)
			if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, name) {
				t.Errorf("%s without --%s: exit %d, %d request(s), output %q", detail.Command, name, code, rec.calls.Load(), out)
			}
		}
	}
}

func TestAFlagAcceptsExactlyTheValuesTheManifestStates(t *testing.T) {
	_, details := manifest(t)
	seen := []string{}
	for _, detail := range details {
		for _, flag := range detail.Flags {
			if len(flag.Values) == 0 {
				continue
			}
			seen = append(seen, detail.Command+" --"+flag.Name)
			for _, value := range append(slices.Clone(flag.Values), "no-such-value") {
				values := requiredArguments(t, detail)
				values[flag.Name] = value
				for _, other := range detail.Flags {
					if detail.Command == "find" && (other.Name == "space-id" || other.Name == "board-id") {
						values[other.Name] = "1"
					}
				}
				code, out, rec := runMalformed(t, "", commandLine(detail, values)...)
				accepted := value != "no-such-value"
				if accepted && code != 0 || !accepted && (code != ExitError || rec.calls.Load() != 0) {
					t.Errorf("%s --%s %s: exit %d, %d request(s), output %q", detail.Command, flag.Name, value, code, rec.calls.Load(), out)
				}
			}
			completed, err := executeRoot(t, append(append([]string{cobra.ShellCompNoDescRequestCmd}, strings.Fields(detail.Command)...), "--"+flag.Name, "")...)
			if err != nil || !strings.HasPrefix(completed, strings.Join(flag.Values, "\n")+"\n:") {
				t.Errorf("%s --%s completes to %q (error %v)", detail.Command, flag.Name, completed, err)
			}
		}
	}
	want := []string{
		"doctor --format", "find --type", "items-export --csv-safety", "items-export --format",
		"raw get-item --expand", "raw get-space --expand", "raw list-items --expand", "raw list-items --subitems-behaviour",
		"raw list-spaces --expand", "raw list-subitems --expand", "raw list-users --status", "raw list-users --type",
	}
	if slices.Sort(seen); !slices.Equal(seen, want) {
		t.Errorf("flags with stated values: %q", seen)
	}
}

func TestTheDescriptionOfOneCommand(t *testing.T) {
	var bulk, export, upload commandDetail
	decodeOutput(t, &bulk, "commands", "items-bulk-update")
	want := commandDetail{
		Command: "items-bulk-update", Summary: "Update many items in one pass from a JSON array or JSON Lines (dry-run aware).", Effect: "write",
		Operations: []commandOperation{{"updateItemFields", plakysdk.Operations["updateItemFields"]}},
		Stdin:      []string{"--file -"},
		Flags: []commandFlag{
			{Name: "dry-run", Type: "bool", Usage: "Print per-item plan instead of writing"},
			{Name: "file", Type: "string", Required: true, Usage: "Path to a JSON array or to one JSON object per line; use - for stdin (required)"},
		},
	}
	got, _ := json.Marshal(bulk)
	expected, _ := json.Marshal(want)
	if !bytes.Equal(got, expected) {
		t.Fatalf("%s\nwant %s", got, expected)
	}
	decodeOutput(t, &export, "commands", "items-export")
	index := slices.IndexFunc(export.Flags, func(flag commandFlag) bool { return flag.Name == "format" })
	if format := export.Flags[index]; format.Default != "jsonl" || !slices.Equal(format.Values, []string{"jsonl", "csv"}) {
		t.Fatalf("%+v", format)
	}
	decodeOutput(t, &upload, "commands", "raw", "override-subscriptions")
	if upload.Effect != "destructive" || !slices.Equal(upload.Stdin, []string{"--body @-"}) || upload.Description == "" {
		t.Fatalf("%+v", upload)
	}
	var group commandList
	decodeOutput(t, &group, "commands", "raw")
	if len(group.Commands) != len(plakysdk.Operations) {
		t.Fatalf("%d raw commands", len(group.Commands))
	}
	for _, args := range [][]string{{"commands", "no-such-command"}, {"commands", "raw", "no-such-command"}, {"commands", "doctor", "extra"}} {
		if _, err := executeRoot(t, args...); err == nil || !strings.Contains(err.Error(), "unknown command") {
			t.Errorf("%q: %v", args, err)
		}
	}
}

func TestTheSkillIsPrintedAsItIsEmbedded(t *testing.T) {
	out, err := executeRoot(t, "skill")
	if err != nil || out != skillText || !strings.HasPrefix(strings.ReplaceAll(out, "\r\n", "\n"), "---\nname: plaky115-cli\ndescription: ") {
		t.Fatalf("error %v, output %q", err, out)
	}
	for _, status := range exitStatuses {
		if !strings.Contains(out, "\n| "+strconv.Itoa(status.Status)+" | ") {
			t.Errorf("the skill does not state exit status %d", status.Status)
		}
	}
}
