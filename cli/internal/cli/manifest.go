package cli

import (
	_ "embed"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

//go:embed skill.md
var skillText string

const effectLocal = "local"

var curatedOperations = map[string]string{
	"comments-add":                 "createItemComment",
	"comments-thread":              "listItemComments",
	"doctor":                       "getCurrentUser",
	"fields-list":                  "getBoard",
	"find":                         "listSpaces,listBoards,listItems",
	"item-files-download-link":     "getItemFileDownload",
	"item-files-list":              "listItemFiles",
	"item-files-upload":            "uploadItemFile",
	"item-groups-archive":          "archiveItemGroup",
	"item-groups-create":           "createItemGroup",
	"item-groups-list":             "listItemGroups",
	"items-bulk-update":            "updateItemFields",
	"items-create-simple":          "createItem",
	"items-export":                 "getBoard,listItems",
	"items-get-subscriptions":      "getSubscriptions",
	"items-move-to-group":          "moveItemToGroup",
	"items-override-subscriptions": "overrideSubscriptions",
	"reactions-replace":            "replaceCommentReactions",
	"workspace-map":                "listSpaces,listBoards",
}

type exitStatus struct {
	Status  int    `json:"status"`
	Meaning string `json:"meaning"`
}

var exitStatuses = []exitStatus{
	{0, "The command succeeded."},
	{ExitError, "A usage, validation, configuration or local error, a cancellation, or an export stopped by a cap."},
	{ExitAPI, "The API request failed and no write is in doubt."},
	{ExitUncertainWrite, "A write was sent and its outcome is unknown. Read the target before you send it again. It does not mean that a key is missing."},
	{ExitClosedPipe, "The reader of stdout closed it and no write was sent."},
}

type commandSummary struct {
	Command    string   `json:"command"`
	Summary    string   `json:"summary"`
	Effect     string   `json:"effect"`
	Operations []string `json:"operations,omitempty"`
}

type commandDetail struct {
	Command     string             `json:"command"`
	Summary     string             `json:"summary"`
	Description string             `json:"description,omitempty"`
	Effect      string             `json:"effect"`
	Operations  []commandOperation `json:"operations,omitempty"`
	Arguments   []string           `json:"arguments,omitempty"`
	Stdin       []string           `json:"stdin,omitempty"`
	Flags       []commandFlag      `json:"flags"`
}

type commandOperation struct {
	ID string `json:"operationId"`
	plakysdk.Operation
}

type commandFlag struct {
	Name       string   `json:"name"`
	Type       string   `json:"type"`
	Required   bool     `json:"required,omitempty"`
	Repeatable bool     `json:"repeatable,omitempty"`
	Values     []string `json:"values,omitempty"`
	Default    string   `json:"default,omitempty"`
	Usage      string   `json:"usage"`
}

type commandList struct {
	Version      string           `json:"version"`
	ExitStatuses []exitStatus     `json:"exitStatuses"`
	GlobalFlags  []commandFlag    `json:"globalFlags"`
	Commands     []commandSummary `json:"commands"`
}

func newCommandsCommand(root *cobra.Command) *cobra.Command {
	return &cobra.Command{
		Use:   "commands [command...]",
		Short: "Describe every command, or one, as JSON. Needs no key and sends nothing.",
		RunE: func(cmd *cobra.Command, args []string) error {
			target := root
			for _, name := range args {
				index := slices.IndexFunc(target.Commands(), func(child *cobra.Command) bool { return child.Name() == name })
				if index < 0 {
					return fmt.Errorf("unknown command %q", strings.Join(args, " "))
				}
				target = target.Commands()[index]
			}
			if !target.HasSubCommands() {
				return plakydx.EmitJSON(cmd, describeCommand(target))
			}
			list := commandList{Version: Version, ExitStatuses: exitStatuses, GlobalFlags: describeFlags(root.PersistentFlags())}
			for _, command := range leafCommands(target) {
				detail := describeCommand(command)
				summary := commandSummary{Command: detail.Command, Summary: detail.Summary, Effect: detail.Effect}
				for _, operation := range detail.Operations {
					summary.Operations = append(summary.Operations, operation.ID)
				}
				list.Commands = append(list.Commands, summary)
			}
			return plakydx.EmitJSON(cmd, list)
		},
	}
}

func newSkillCommand() *cobra.Command {
	return &cobra.Command{
		Use:   "skill",
		Short: "Print the agent skill for this version of the CLI, in Markdown.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			_, err := fmt.Fprint(cmd.OutOrStdout(), skillText)
			return err
		},
	}
}

func leafCommands(cmd *cobra.Command) []*cobra.Command {
	var leaves []*cobra.Command
	for _, child := range cmd.Commands() {
		switch {
		case child.Name() == "help" || strings.HasPrefix(child.Name(), "__"):
		case child.HasSubCommands():
			leaves = append(leaves, leafCommands(child)...)
		default:
			leaves = append(leaves, child)
		}
	}
	return leaves
}

func describeCommand(cmd *cobra.Command) commandDetail {
	name := strings.TrimPrefix(cmd.CommandPath(), cmd.Root().Name()+" ")
	detail := commandDetail{
		Command: name, Summary: cmd.Short, Description: cmd.Long, Effect: effectLocal, Arguments: cmd.ValidArgs, Flags: describeFlags(cmd.LocalNonPersistentFlags()),
	}
	operations := cmd.Annotations[plakydx.OperationsAnnotation]
	if operations == "" {
		operations = curatedOperations[name]
	}
	for _, id := range splitList(operations) {
		operation := plakysdk.Operations[id]
		detail.Operations = append(detail.Operations, commandOperation{id, operation})
		if effectRank(operation.Effect) > effectRank(detail.Effect) {
			detail.Effect = operation.Effect
		}
	}
	for _, name := range slices.Sorted(maps.Keys(commandStdinConsumers(cmd))) {
		detail.Stdin = append(detail.Stdin, map[string]string{"body": "--body @-", "file": "--file -"}[name])
	}
	return detail
}

func effectRank(effect string) int {
	return slices.Index([]string{effectLocal, plakysdk.EffectRead, plakysdk.EffectWrite, plakysdk.EffectDestructive}, effect)
}

func splitList(text string) []string {
	if text == "" {
		return nil
	}
	return strings.Split(text, ",")
}

func describeFlags(flags *pflag.FlagSet) []commandFlag {
	described := []commandFlag{}
	flags.VisitAll(func(flag *pflag.Flag) {
		if flag.Hidden || flag.Name == "help" || flag.Name == "api-key" {
			return
		}
		_, repeatable := flag.Value.(pflag.SliceValue)
		entry := commandFlag{
			Name: flag.Name, Type: flag.Value.Type(), Repeatable: repeatable, Values: flag.Annotations[plakydx.FlagValuesAnnotation], Usage: flag.Usage,
			Required: flag.Annotations[plakydx.RequiredFlagAnnotation] != nil || flag.Annotations[cobra.BashCompOneRequiredFlag] != nil,
		}
		if !slices.Contains([]string{"", "[]", "false", "0"}, flag.DefValue) {
			entry.Default = flag.DefValue
		}
		described = append(described, entry)
	})
	return described
}
