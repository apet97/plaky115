package cli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/apet97/plaky115-cli/internal/cli/raw"
	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

type clientFactory func(*cobra.Command) (*plakysdk.Client, error)

var (
	Version   = "dev"
	BuildTime = "unknown"
)

const (
	stdinConsumerAnnotation = "plaky115.stdin-consumer"
	maxAPIKeyBytes          = 8 * 1024
)

func NewRootCommand() (*cobra.Command, error) {
	root, _, err := newRootCommand(nil, nil)
	return root, err
}

// newRootCommand builds the command tree. args is the command line, searched
// for keys. onWriteDispatch, when set, runs each time a command hands a write to
// the HTTP client, which lets the caller tell a failure before any write apart
// from one that may have been applied. The second result presents errors with
// the keys this run was given.
func newRootCommand(args []string, onWriteDispatch func()) (*cobra.Command, func() errorPrinter, error) {
	root := &cobra.Command{
		Use:           "plaky115",
		Short:         "Unofficial Plaky115 CLI (hand-crafted toolkit).",
		Long:          "Plaky115 CLI: hand-crafted Plaky API client with raw operations under `plaky115 raw <op>` and curated workflows at top level. Not affiliated with Plaky or CAKE.com.",
		Version:       Version,
		SilenceUsage:  true,
		SilenceErrors: true,
	}
	root.SetVersionTemplate("plaky115 version {{.Version}} (built " + BuildTime + ")\n")

	root.PersistentFlags().String("server-url", "", "Override Plaky API base URL (default: https://api.plaky.com)")
	keys := &keySource{root: root, args: args}
	root.PersistentFlags().Var(&keys.flag, "api-key", "Deprecated: Plaky API key in argv; prefer PLAKY115_API_KEY or --api-key-stdin")
	root.PersistentFlags().Bool("api-key-stdin", false, "Read the Plaky API key as one line from stdin")
	root.PersistentFlags().String("timeout", "", "HTTP timeout as a duration, for example 10s or 2m (0s uses the 30s default)")
	root.PersistentFlags().Var(plakydx.DecimalIntDefault(plakysdk.DefaultMaxRetries), "max-retries", "Maximum retries for transient GET failures (0 disables retries)")
	root.PersistentFlags().String("user-agent", "", "Override the User-Agent sent to Plaky")
	root.PersistentFlags().Bool("json", false, "Emit errors as a JSON envelope on stderr")
	root.PersistentPreRunE = func(cmd *cobra.Command, args []string) error {
		if err := validateStdinOwnership(cmd, args); err != nil {
			return err
		}
		if err := validateRepeatedFlags(cmd); err != nil {
			return err
		}
		if err := validateEmptyStringFlags(cmd); err != nil {
			return err
		}
		if err := validateFlagValues(cmd); err != nil {
			return err
		}
		return validateHeaderFlags(cmd)
	}

	getClient := func(cmd *cobra.Command) (*plakysdk.Client, error) {
		client, err := buildClient(keys)
		if err != nil {
			return nil, err
		}
		if onWriteDispatch == nil {
			return client, nil
		}
		return client.WithWriteDispatchObserver(onWriteDispatch), nil
	}
	printer := func() errorPrinter {
		spellings := keys.all()
		for _, key := range spellings {
			// As %q spells it in an error, which differs from JSON for a character that does not print.
			quoted := strconv.Quote(key)
			spellings = append(spellings, quoted[1:len(quoted)-1])
		}
		return errorPrinter{redactor: plakysdk.NewRedactor(spellings...)}
	}

	root.AddCommand(raw.NewRawRoot(getClient))
	root.AddCommand(newDoctorCommand(keys))
	root.AddCommand(newWorkspaceMapCommand(getClient))
	root.AddCommand(newFindCommand(getClient))
	root.AddCommand(newFieldsListCommand(getClient))
	root.AddCommand(newItemsCreateSimpleCommand(getClient))
	root.AddCommand(newItemsMoveToGroupCommand(getClient), newItemsGetSubscriptionsCommand(getClient), newItemsOverrideSubscriptionsCommand(getClient))
	root.AddCommand(newItemGroupsListCommand(getClient))
	root.AddCommand(newItemGroupsCreateCommand(getClient))
	root.AddCommand(newItemGroupsArchiveCommand(getClient))
	root.AddCommand(newItemFilesListCommand(getClient))
	root.AddCommand(newItemFilesUploadCommand(getClient))
	root.AddCommand(newItemFilesDownloadLinkCommand(getClient))
	root.AddCommand(newItemsBulkUpdateCommand(getClient, printer))
	root.AddCommand(newItemsExportCommand(getClient))
	root.AddCommand(newCommentsAddCommand(getClient))
	root.AddCommand(newCommentsThreadCommand(getClient))
	root.AddCommand(newReactionsReplaceCommand(getClient))
	root.AddCommand(newCompletionCommand(root))

	return root, printer, nil
}

// keySource holds where the API key of a run comes from. A run uses one key and
// may have been given others, on a command line that was refused before its flags
// were applied for example, and no error may print any of them. It is settled
// once the CLI has the key it uses, which is before any request.
type keySource struct {
	root    *cobra.Command
	args    []string
	flag    apiKeyFlag
	stdin   *stdinKey
	settled bool
}

// stdinKey is the outcome of the one read of --api-key-stdin. The lines are what
// was on it, whether or not they were accepted as a key.
type stdinKey struct {
	key   string
	lines []string
	err   error
}

// lateStdinWait bounds the read that an error makes up for, so that a pipe its
// writer holds open does not withhold the error.
const lateStdinWait = time.Second

// fromStdin reads the key of --api-key-stdin once.
func (s *keySource) fromStdin() (string, error) {
	if s.stdin == nil {
		s.stdin = readAPIKey(s.root)
	}
	return s.stdin.key, s.stdin.err
}

// apiKeyFlag keeps every value --api-key was given. The last one is the key of the run.
type apiKeyFlag struct{ given []string }

func (f *apiKeyFlag) Set(value string) error { f.given = append(f.given, value); return nil }
func (f *apiKeyFlag) Type() string           { return "string" }
func (f *apiKeyFlag) String() string {
	if len(f.given) == 0 {
		return ""
	}
	return f.given[len(f.given)-1]
}

// all returns every key this run was given. Before the key is settled the flags
// may have been parsed in part, so what the arguments spell counts as well.
func (s *keySource) all() []string {
	var keys []string
	if !s.settled {
		keys = s.spelled()
	}
	keys = append(keys, s.flag.given...)
	if s.stdin != nil {
		keys = append(keys, s.stdin.lines...)
	}
	return append(keys, os.Getenv("PLAKY115_API_KEY"), os.Getenv("PLAKY115_API_KEY_AUTH"))
}

// spelled returns what the arguments give as a key. An error can precede the read
// of --api-key-stdin, so that read is made up for here, except from a terminal,
// where nothing has been typed yet. When no line was read, any argument may be the
// key.
func (s *keySource) spelled() []string {
	var keys []string
	stdin := false
	for index, arg := range s.args {
		if !strings.HasPrefix(arg, "-") {
			continue
		}
		name, value, assigned := strings.Cut(arg, "=")
		next := ""
		if index+1 < len(s.args) {
			next = s.args[index+1]
		}
		switch strings.TrimLeft(name, "-") {
		case "api-key":
			keys = append(keys, value)
			if value == "" {
				keys = append(keys, next)
			}
		case "api-key-stdin":
			keys = append(keys, value)
			if given, err := strconv.ParseBool(value); !assigned || (err == nil && given) {
				stdin = true
			}
			// A key given as if this flag took a value is an argument of the command.
			if !assigned && !strings.HasPrefix(next, "-") && !isCommandName(s.root, next) {
				keys = append(keys, next)
			}
		}
	}
	if stdin && s.stdin == nil && !isTerminal(s.root.InOrStdin()) {
		arrived := make(chan *stdinKey, 1)
		go func() { arrived <- readAPIKey(s.root) }()
		select {
		case s.stdin = <-arrived:
		case <-time.After(lateStdinWait):
			s.stdin = &stdinKey{err: fmt.Errorf("--api-key-stdin: no key arrived")}
		}
	}
	if stdin && (s.stdin == nil || len(s.stdin.lines) == 0) {
		keys = append(keys, s.values()...)
	}
	return keys
}

// values returns the arguments, and the values assigned to a flag in one, that
// do not name a command, with and without the @ that marks a file.
func (s *keySource) values() []string {
	var values []string
	for _, arg := range s.args {
		if strings.HasPrefix(arg, "-") {
			_, arg, _ = strings.Cut(arg, "=")
		}
		if !isCommandName(s.root, arg) {
			values = append(values, arg, strings.TrimPrefix(arg, "@"))
		}
	}
	return values
}

func isCommandName(root *cobra.Command, name string) bool {
	return slices.ContainsFunc(root.Commands(), func(command *cobra.Command) bool {
		return command.Name() == name || isCommandName(command, name)
	})
}

func isTerminal(input any) bool {
	file, ok := input.(*os.File)
	if !ok {
		return false
	}
	info, err := file.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

// givenAPIKey is the key given by flag or by environment.
func givenAPIKey(root *cobra.Command) string {
	if key, _ := root.PersistentFlags().GetString("api-key"); key != "" {
		return key
	}
	if key := os.Getenv("PLAKY115_API_KEY"); key != "" {
		return key
	}
	return os.Getenv("PLAKY115_API_KEY_AUTH")
}

func buildClient(keys *keySource) (*plakysdk.Client, error) {
	opts, err := clientOptions(keys)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(opts.APIKey) == "" {
		return nil, fmt.Errorf("API key required: set PLAKY115_API_KEY or pass --api-key-stdin")
	}
	keys.settled = true
	return plakysdk.New(opts)
}

func clientOptions(keys *keySource) (plakysdk.ClientOptions, error) {
	root := keys.root
	apiKey := givenAPIKey(root)
	readStdin, _ := root.PersistentFlags().GetBool("api-key-stdin")
	if root.PersistentFlags().Changed("api-key") {
		if readStdin {
			return plakysdk.ClientOptions{}, fmt.Errorf("--api-key and --api-key-stdin cannot be used together")
		}
		warnDeprecatedFlag(root, "--api-key", "--api-key exposes credentials through argv; prefer PLAKY115_API_KEY or --api-key-stdin")
	} else if readStdin {
		value, err := keys.fromStdin()
		if err != nil {
			return plakysdk.ClientOptions{}, err
		}
		apiKey = value
	}
	serverURL, _ := root.PersistentFlags().GetString("server-url")
	timeoutText, _ := root.PersistentFlags().GetString("timeout")
	userAgent, _ := root.PersistentFlags().GetString("user-agent")
	if userAgent == "" {
		userAgent = "plaky115-cli/" + Version
	}
	var timeout time.Duration
	if timeoutText != "" {
		parsed, err := time.ParseDuration(timeoutText)
		if err != nil {
			// Its own error escapes a character byte by byte, as nothing else here does.
			return plakysdk.ClientOptions{}, fmt.Errorf("invalid --timeout: invalid duration %q", timeoutText)
		}
		if parsed < 0 {
			return plakysdk.ClientOptions{}, fmt.Errorf("--timeout must be non-negative")
		}
		timeout = parsed
	}

	maxRetries, _ := root.PersistentFlags().GetInt("max-retries")
	if maxRetries < 0 || maxRetries > plakysdk.MaxGETRetries {
		return plakysdk.ClientOptions{}, fmt.Errorf("--max-retries must be between 0 and %d", plakysdk.MaxGETRetries)
	}
	return plakysdk.ClientOptions{APIKey: apiKey, ServerURL: serverURL, Timeout: timeout, UserAgent: userAgent, MaxRetries: &maxRetries}, nil
}

// warnDeprecatedFlag prints a warning on stderr: a text line, or under --json
// one JSON object on a line of its own, so that every stderr line stays
// machine-readable.
func warnDeprecatedFlag(root *cobra.Command, flag, message string) {
	if asJSON, _ := root.PersistentFlags().GetBool("json"); !asJSON {
		_, _ = fmt.Fprintln(root.ErrOrStderr(), "warning: "+message)
		return
	}
	line, _ := json.Marshal(map[string]any{"warning": map[string]any{"category": "deprecated", "flag": flag, "message": message}})
	_, _ = fmt.Fprintln(root.ErrOrStderr(), string(line))
}

func readAPIKey(cmd *cobra.Command) *stdinKey {
	data, err := plakydx.ReadBoundedStdin(cmd, maxAPIKeyBytes, "--api-key-stdin")
	if err != nil {
		return &stdinKey{err: err}
	}
	key, err := parseAPIKey(data)
	return &stdinKey{key: key, lines: strings.FieldsFunc(string(data), func(r rune) bool { return r == '\n' || r == '\r' }), err: err}
}

func parseAPIKey(data []byte) (string, error) {
	if newline := bytes.IndexByte(data, '\n'); newline >= 0 {
		if newline != len(data)-1 {
			return "", fmt.Errorf("--api-key-stdin accepts exactly one line")
		}
		data = data[:newline]
		data = bytes.TrimSuffix(data, []byte{'\r'})
	}
	if bytes.IndexByte(data, '\r') >= 0 {
		return "", fmt.Errorf("--api-key-stdin accepts exactly one line")
	}
	key := string(data)
	if key == "" || strings.TrimSpace(key) != key {
		return "", fmt.Errorf("--api-key-stdin requires one non-empty line")
	}
	return key, nil
}

// validateHeaderFlags runs before every command that has the flag, raw or
// curated, so a --dry-run refuses the key that execution would refuse. Go would
// send any other character as UTF-8 bytes, where a fetch client sends Latin-1
// or refuses the value, and a value with spaces around it without them.
func validateHeaderFlags(cmd *cobra.Command) error {
	if flag := cmd.Flags().Lookup("idempotency-key"); flag != nil && !plakysdk.IsPrintableASCII(flag.Value.String()) {
		return fmt.Errorf("--idempotency-key must use printable ASCII only")
	}
	for _, name := range []string{"idempotency-key", "user-agent"} {
		flag := cmd.Flags().Lookup(name)
		if flag == nil || !flag.Changed {
			continue
		}
		switch value := flag.Value.String(); strings.Trim(value, " \t") {
		case "":
			return fmt.Errorf("--%s: a blank value is not allowed", name)
		case value:
		default:
			return fmt.Errorf("--%s: spaces around the value are not allowed, because HTTP drops them", name)
		}
	}
	return nil
}

// validateFlagValues runs before every command, raw or curated, and refuses a
// value that is itself a flag of the command. pflag takes whatever follows a
// flag as its value, so in --title $UNSET --dry-run the title would be
// "--dry-run" and the write would be sent.
func validateFlagValues(cmd *cobra.Command) error {
	names := map[string]bool{"-h": true, "--help": true}
	cmd.Flags().VisitAll(func(flag *pflag.Flag) { names["--"+flag.Name] = true })
	var err error
	cmd.Flags().Visit(func(flag *pflag.Flag) {
		values := []string{flag.Value.String()}
		if list, repeated := flag.Value.(pflag.SliceValue); repeated {
			values = list.GetSlice()
		}
		for _, value := range values {
			if name, _, _ := strings.Cut(value, "="); err == nil && names[name] {
				err = fmt.Errorf("--%s: the value is the flag %s; give --%s a value, or leave it out", flag.Name, name, flag.Name)
			}
		}
	})
	return err
}

// validateRepeatedFlags runs before every command, raw or curated, and refuses
// an empty entry of any flag that takes a list. pflag reads a list holding one
// empty string back as an empty list, so a value from an unset shell variable
// would otherwise drop a filter or stand for "no subscribers".
func validateRepeatedFlags(cmd *cobra.Command) error {
	var err error
	cmd.Flags().VisitAll(func(flag *pflag.Flag) {
		list, repeated := flag.Value.(pflag.SliceValue)
		if err == nil && repeated && slices.Contains(list.GetSlice(), "") {
			err = fmt.Errorf("--%s: an empty value is not allowed", flag.Name)
		}
	})
	return err
}

// validateEmptyStringFlags runs before every command, raw or curated, and
// refuses an empty value given to a string flag. Read back, "" is also what a
// flag that was not given holds, so the command would go on as if it had not
// been: without the header, under the default name or server, with no filter.
// A flag whose empty value is a value of its own carries the annotation
// plakydx.EmptyValueAllowed, and its command tells the two apart by Changed.
func validateEmptyStringFlags(cmd *cobra.Command) error {
	var err error
	cmd.Flags().VisitAll(func(flag *pflag.Flag) {
		if err == nil && flag.Changed && flag.Value.Type() == "string" && flag.Value.String() == "" && flag.Annotations[plakydx.EmptyValueAllowed] == nil {
			err = fmt.Errorf("--%s: an empty value is not allowed", flag.Name)
		}
	})
	return err
}

func validateStdinOwnership(cmd *cobra.Command, _ []string) error {
	consumers := make([]string, 0, 3)
	if flag := cmd.Flag("api-key-stdin"); flag != nil && flag.Value.String() == "true" {
		consumers = append(consumers, "--api-key-stdin")
	}
	declared := commandStdinConsumers(cmd)
	if declared["body"] {
		if value, err := cmd.Flags().GetString("body"); err == nil && value == "@-" {
			consumers = append(consumers, "--body @-")
		}
	}
	if declared["file"] {
		if value, err := cmd.Flags().GetString("file"); err == nil && value == "-" {
			consumers = append(consumers, "--file -")
		}
	}
	if len(consumers) > 1 {
		return fmt.Errorf("stdin has multiple active consumers: %s", strings.Join(consumers, ", "))
	}
	return nil
}

func commandStdinConsumers(cmd *cobra.Command) map[string]bool {
	consumers := map[string]bool{}
	for current := cmd; current != nil; current = current.Parent() {
		if current.Annotations != nil {
			for _, consumer := range strings.Split(current.Annotations[stdinConsumerAnnotation], ",") {
				if consumer == "body" || consumer == "file" {
					consumers[consumer] = true
				}
			}
		}
	}
	if cmd.Flag("body") != nil {
		consumers["body"] = true
	}
	if cmd.Flag("file") != nil {
		consumers["file"] = true
	}
	return consumers
}

func newDoctorCommand(keys *keySource) *cobra.Command {
	return &cobra.Command{
		Use:   "doctor",
		Short: "Print CLI configuration and basic status",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			opts, err := clientOptions(keys)
			if err != nil {
				return err
			}
			serverURL, err := plakysdk.ParseServerURL(opts.ServerURL)
			if err != nil {
				return err
			}
			configured := "no"
			if strings.TrimSpace(opts.APIKey) != "" {
				configured = "yes"
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "plaky115 doctor\n  serverURL        : %s\n  apiKeyConfigured : %s\n", serverURL.String(), configured)
			return err
		},
	}
}
