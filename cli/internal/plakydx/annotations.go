package plakydx

import (
	"github.com/spf13/cobra"
)

const (
	OperationsAnnotation   = "plaky115.operations"
	RequiredFlagAnnotation = "plaky115.required"
	FlagValuesAnnotation   = "plaky115.values"
)

func RequireFlags(cmd *cobra.Command, names ...string) {
	for _, name := range names {
		must(cmd.Flags().SetAnnotation(name, RequiredFlagAnnotation, []string{"true"}))
	}
}

func FlagValues(cmd *cobra.Command, name string, values ...string) {
	must(cmd.Flags().SetAnnotation(name, FlagValuesAnnotation, values))
	must(cmd.RegisterFlagCompletionFunc(name, cobra.FixedCompletions(values, cobra.ShellCompDirectiveNoFileComp)))
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}
