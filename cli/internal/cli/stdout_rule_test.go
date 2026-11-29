package cli

import (
	"bytes"
	"net/http"
	"strings"
	"testing"
)

// The rule cli/README.md states for response data on stdout: the response is
// decoded and written again, not copied. A number keeps its spelling, except
// an integer outside the range a double holds exactly, which JSON output
// prints as a string of its digits and a CSV cell prints as the digits.
func TestStdoutPrintsResponseDataByTheDocumentedRule(t *testing.T) {
	// U+2028 and U+2029, which JSON allows unescaped inside a string.
	const lineSeparators = string(rune(0x2028)) + string(rune(0x2029))
	const value = `{"z":1,"lines":"` + lineSeparators + `","unsafe":9007199254740993,"safe":9007199254740991,"edge":-9007199254740992,` +
		`"huge":123456789012345678901234567890,"frac":1.50,"exp":1E2,"negzero":-0,"wide":9007199254740993.0,` +
		`"html":"<b>&</b>","escaped":"\u00e9\/","lone":"\ud800","dup":1,"dup":2,"nested":[{"id":9223372036854775807}]}`
	useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/items"):
			return workflowResponse(200, `{"data":[{"id":9007199254740993,"extra":`+value+`,"fields":[{"key":"k","title":"K","value":-9007199254740993}]}],"hasMore":false}`), nil
		case strings.HasSuffix(r.URL.Path, "/boards/2"):
			return workflowResponse(200, `{"id":2,"fields":[{"key":"k","title":"K"}]}`), nil
		}
		return workflowResponse(200, value), nil
	})
	// JSON output writes <, >, & and the two line separators as escapes; a CSV
	// cell that holds JSON writes only the separators so.
	separators := []string{lineSeparators[:3], `\` + "u2028", lineSeparators[3:], `\` + "u2029"}
	escaped := strings.NewReplacer(append([]string{"<", `\` + "u003c", ">", `\` + "u003e", "&", `\` + "u0026"}, separators...)...).Replace
	inCSV := strings.NewReplacer(separators...).Replace
	export := []string{"items-export", "--space-id", "1", "--board-id", "2", "--format"}
	const jsonl = `{"dup":2,"edge":"-9007199254740992","escaped":"é/","exp":1E2,"frac":1.50,"html":"<b>&</b>",` +
		`"huge":"123456789012345678901234567890","lines":"` + lineSeparators + `","lone":"` + "�" + `","negzero":-0,"nested":[{"id":"9223372036854775807"}],` +
		`"safe":9007199254740991,"unsafe":"9007199254740993","wide":9007199254740993.0,"z":1}`
	for _, test := range []struct {
		args []string
		want string
	}{
		{args: []string{"raw", "get-current-user"}, want: escaped(`{
  "dup": 2,
  "edge": "-9007199254740992",
  "escaped": "é/",
  "exp": 1E2,
  "frac": 1.50,
  "html": "<b>&</b>",
  "huge": "123456789012345678901234567890",
  "lines": "` + lineSeparators + `",
  "lone": "` + "�" + `",
  "negzero": -0,
  "nested": [
    {
      "id": "9223372036854775807"
    }
  ],
  "safe": 9007199254740991,
  "unsafe": "9007199254740993",
  "wide": 9007199254740993.0,
  "z": 1
}
`)},
		{args: append(export[:len(export):len(export)], "jsonl"), want: `{"extra":` + escaped(jsonl) + `,"fields":[{"key":"k","title":"K","value":"-9007199254740993"}],"id":"9007199254740993"}` + "\n"},
		{args: append(export[:len(export):len(export)], "csv"), want: "archived,board,commentCount,createdAt,createdBy,deleted,deletedAt,extra,fileCount,group,id,parent,ranking,space,subitems,subscribedTeams,subscribedUsers,title,K\n" +
			`,,,,,,,"{""dup"":2,""edge"":-9007199254740992,""escaped"":""é/"",""exp"":1E2,""frac"":1.50,""html"":""<b>&</b>"",` +
			`""huge"":123456789012345678901234567890,""lines"":""` + inCSV(lineSeparators) + `"",""lone"":""` + "�" + `"",""negzero"":-0,""nested"":[{""id"":9223372036854775807}],` +
			`""safe"":9007199254740991,""unsafe"":9007199254740993,""wide"":9007199254740993.0,""z"":1}",,,9007199254740993,,,,,,,,-9007199254740993` + "\n"},
	} {
		var stdout, stderr bytes.Buffer
		if code := Run(test.args, &stdout, &stderr); code != 0 || stdout.String() != test.want {
			t.Fatalf("%v: exit %d, stderr %q\n got %q\nwant %q", test.args, code, &stderr, &stdout, test.want)
		}
	}
}
