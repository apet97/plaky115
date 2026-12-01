package cli

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/spf13/cobra"
)

var (
	fencePattern    = regexp.MustCompile("^ *```")
	codeSpanPattern = regexp.MustCompile("`([^`]*)`")
)

type invocation struct {
	line     int
	text     string
	complete bool
}

func documentedInvocations(text string, script bool) []invocation {
	var found []invocation
	fenced := script
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	for index := 0; index < len(lines); index++ {
		line, at := lines[index], index+1
		if !script && fencePattern.MatchString(line) {
			fenced = !fenced
			continue
		}
		if !fenced {
			for _, span := range codeSpanPattern.FindAllStringSubmatch(line, -1) {
				if strings.HasPrefix(span[1], "plaky115 ") {
					found = append(found, invocation{at, span[1], false})
				}
			}
			continue
		}
		for strings.HasSuffix(line, "\\") && index+1 < len(lines) {
			index++
			line = strings.TrimSuffix(line, "\\") + " " + strings.TrimSpace(lines[index])
		}
		for _, command := range shellCommands(strings.TrimSpace(line)) {
			found = append(found, invocation{at, command, true})
		}
	}
	return found
}

func shellCommands(line string) []string {
	var commands []string
	var current strings.Builder
	quote := rune(0)
	flush := func() {
		text := strings.TrimPrefix(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(current.String()), "$ ")), "./")
		if text == "plaky115" || strings.HasPrefix(text, "plaky115 ") {
			commands = append(commands, text)
		}
		current.Reset()
	}
	for _, r := range line {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			}
		case r == '\'' || r == '"':
			quote = r
		case strings.ContainsRune("|;&()", r):
			flush()
			continue
		case r == '#' && (current.Len() == 0 || strings.HasSuffix(current.String(), " ")):
			flush()
			return commands
		}
		current.WriteRune(r)
	}
	flush()
	return commands
}

func shellWords(text string) []string {
	var words []string
	var word strings.Builder
	quote, started := rune(0), false
	for _, r := range text {
		switch {
		case quote != 0 && r == quote:
			quote = 0
		case quote == 0 && (r == '\'' || r == '"'):
			quote, started = r, true
		case quote == 0 && r == ' ':
			if started {
				words = append(words, word.String())
			}
			word.Reset()
			started = false
		default:
			word.WriteRune(r)
			started = true
		}
	}
	if started {
		words = append(words, word.String())
	}
	if end := slices.IndexFunc(words, func(word string) bool {
		return strings.HasPrefix(word, ">") || strings.HasPrefix(word, "<") && word != "<" && !strings.HasSuffix(word, ">")
	}); end >= 0 {
		words = words[:end]
	}
	return words
}

func invocationProblem(root *cobra.Command, call invocation) string {
	current := root
	given := map[string]bool{}
	words := shellWords(call.text)[1:]
	placeholder, expanded := false, false
	for index := 0; index < len(words); index++ {
		word := words[index]
		if name, isFlag := strings.CutPrefix(word, "--"); isFlag {
			name, _, assigned := strings.Cut(name, "=")
			if name == "help" || name == "version" || placeholder {
				return ""
			}
			flag := current.Flag(name)
			if flag == nil {
				return fmt.Sprintf("%s has no --%s", current.CommandPath(), name)
			}
			given[name] = true
			if !assigned && flag.NoOptDefVal == "" {
				index++
			}
			continue
		}
		if strings.HasPrefix(word, "${") && strings.HasSuffix(word, "[@]}") {
			expanded = true
			continue
		}
		if strings.HasPrefix(word, "<") || word == "..." || word == "…" {
			placeholder = true
			continue
		}
		child := slices.IndexFunc(current.Commands(), func(child *cobra.Command) bool { return child.Name() == word })
		switch {
		case child >= 0:
			current = current.Commands()[child]
		case current.HasSubCommands():
			return fmt.Sprintf("%s has no command %s", current.CommandPath(), word)
		case current.Name() == "commands":
			if _, _, err := root.Find(words[index:]); err != nil {
				return err.Error()
			}
			return ""
		case len(current.ValidArgs) == 0:
			return fmt.Sprintf("%s takes no argument %s", current.CommandPath(), word)
		}
	}
	if !call.complete || placeholder || expanded || current.HasSubCommands() {
		return ""
	}
	for _, flag := range describeCommand(current).Flags {
		if flag.Required && !given[flag.Name] {
			return fmt.Sprintf("%s needs --%s", current.CommandPath(), flag.Name)
		}
	}
	return ""
}

func documentedFiles(t *testing.T) []string {
	t.Helper()
	top := filepath.Join("..", "..", "..")
	files := []string{
		filepath.Join(top, "README.md"), filepath.Join(top, "SECURITY.md"), filepath.Join(top, "cli", "README.md"),
		filepath.Join(top, "sdk", "README.md"), filepath.Join(top, "mcp-server", "README.md"), "skill.md",
	}
	for _, pattern := range []string{"docs/*.md", "examples/*.md", "examples/*/*.md", "examples/*/*.sh"} {
		matches, err := filepath.Glob(filepath.Join(top, filepath.FromSlash(pattern)))
		if err != nil || len(matches) == 0 {
			t.Fatalf("%s: %v %v", pattern, matches, err)
		}
		files = append(files, matches...)
	}
	return files
}

func TestEveryDocumentedCommandAndFlagExists(t *testing.T) {
	root, err := NewRootCommand()
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, path := range documentedFiles(t) {
		text, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, call := range documentedInvocations(string(text), strings.HasSuffix(path, ".sh")) {
			checked++
			if problem := invocationProblem(root, call); problem != "" {
				t.Errorf("%s:%d: %s: %s", path, call.line, call.text, problem)
			}
		}
	}
	if checked < 75 {
		t.Fatalf("only %d documented commands were found", checked)
	}
}

func TestADocumentedCommandThatDoesNotExistIsReported(t *testing.T) {
	root, err := NewRootCommand()
	if err != nil {
		t.Fatal(err)
	}
	for text, want := range map[string]string{
		"```sh\nplaky115 no-such-command\n```":                                          "has no command no-such-command",
		"```sh\nplaky115 raw no-such-operation\n```":                                    "has no command no-such-operation",
		"```sh\nprintf x | plaky115 items-bulk-update --file - --no-such-flag\n```":     "has no --no-such-flag",
		"```sh\nplaky115 comments-add --space-id 1 \\\n  --board-id 2 --item-id 3\n```": "needs --text",
		"```sh\nplaky115 \"${ARGS[@]}\" doctor --no-such-flag\n```":                     "has no --no-such-flag",
		"```sh\nplaky115 doctor extra\n```":                                             "takes no argument extra",
		"```sh\nplaky115 commands no-such-command\n```":                                 "unknown command",
		"See `plaky115 doctor --no-such-flag` first.":                                   "has no --no-such-flag",
	} {
		calls := documentedInvocations(text, false)
		if len(calls) != 1 || !strings.Contains(invocationProblem(root, calls[0]), want) {
			t.Errorf("%q: %v, want %q", text, calls, want)
		}
	}
	for _, text := range []string{
		"```sh\nplaky115 comments-add --space-id 1 --board-id 2 --item-id 3 --text 'a | b --x'\n```",
		"```sh\nplaky115 items-export --space-id=1 --board-id 2 --format csv > items.csv # a comment\n```",
		"`plaky115 raw <operation> --help` and `plaky115 find`",
	} {
		for _, call := range documentedInvocations(text, false) {
			if problem := invocationProblem(root, call); problem != "" {
				t.Errorf("%q: %s", text, problem)
			}
		}
	}
}
