package cli

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/apet97/plaky115-cli/internal/plakydx"
	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

type doctorReport struct {
	Version          string `json:"version"`
	ServerURL        string `json:"serverURL"`
	APIKeyConfigured bool   `json:"apiKeyConfigured"`
	APIKeySource     string `json:"apiKeySource,omitempty"`
	APIKeyAccepted   *bool  `json:"apiKeyAccepted,omitempty"`
}

func newDoctorCommand(keys *keySource, printer func() errorPrinter) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "doctor",
		Short: "Print the CLI configuration, and with --check try the API key",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			format, _ := cmd.Flags().GetString("format")
			if format != "text" && format != "json" {
				return fmt.Errorf("--format must be text or json")
			}
			opts, err := clientOptions(keys)
			if err != nil {
				return err
			}
			serverURL, err := plakysdk.ParseServerURL(opts.ServerURL)
			if err != nil {
				return err
			}
			report := doctorReport{Version: Version, ServerURL: printer().redactor.Redact(serverURL.String()), APIKeyConfigured: strings.TrimSpace(opts.APIKey) != ""}
			if report.APIKeyConfigured {
				report.APIKeySource = keys.source()
			}
			var checkErr error
			if check, _ := cmd.Flags().GetBool("check"); check {
				checkErr = report.check(cmd, keys, opts)
			}
			if err := report.print(cmd, format); err != nil {
				return err
			}
			return checkErr
		},
	}
	cmd.Flags().Bool("check", false, "Send one read with the API key and report whether it is accepted")
	cmd.Flags().String("format", "text", "Output format: text | json")
	plakydx.FlagValues(cmd, "format", "text", "json")
	return cmd
}

func (r *doctorReport) check(cmd *cobra.Command, keys *keySource, opts plakysdk.ClientOptions) error {
	client, err := keys.client(opts)
	if err != nil {
		return err
	}
	_, err = client.GetCurrentUser(cmd.Context(), plakysdk.GetCurrentUserOptions{})
	var refused *plakysdk.APIError
	if accepted := err == nil; accepted || errors.As(err, &refused) && (refused.Status == 401 || refused.Status == 403) {
		r.APIKeyAccepted = &accepted
	}
	return err
}

func (k *keySource) source() string {
	if key, _ := k.root.PersistentFlags().GetString("api-key"); key != "" {
		return "--api-key"
	}
	if readStdin, _ := k.root.PersistentFlags().GetBool("api-key-stdin"); readStdin {
		return "--api-key-stdin"
	}
	if os.Getenv("PLAKY115_API_KEY") != "" {
		return "PLAKY115_API_KEY"
	}
	return "PLAKY115_API_KEY_AUTH"
}

func (r doctorReport) print(cmd *cobra.Command, format string) error {
	if format == "json" {
		return plakydx.EmitJSON(cmd, r)
	}
	lines := []string{"plaky115 doctor", "serverURL        : " + r.ServerURL, "apiKeyConfigured : " + yesOrNo(r.APIKeyConfigured)}
	if r.APIKeySource != "" {
		lines = append(lines, "apiKeySource     : "+r.APIKeySource)
	}
	if r.APIKeyAccepted != nil {
		lines = append(lines, "apiKeyAccepted   : "+yesOrNo(*r.APIKeyAccepted))
	}
	_, err := fmt.Fprintln(cmd.OutOrStdout(), strings.Join(lines, "\n  "))
	return err
}

func yesOrNo(value bool) string {
	if value {
		return "yes"
	}
	return "no"
}
