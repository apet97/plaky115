package cli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// JSON text can spell a number no IEEE double holds. Plaky answered 200 to
// {"value":1e400} on a NUMBER field on 2026-11-29 and then failed every read
// of that item, so such a number is refused before any request.
func TestANumberOutsideTheRangeOfADoubleIsRefusedBeforeAnyRequest(t *testing.T) {
	item := []string{"--space-id", "1", "--board-id", "2", "--item-id", "3"}
	field := append(append([]string{"raw", "update-item-field"}, item...), "--item-field-key", "number-1")
	fields := append([]string{"raw", "update-item-fields"}, item...)
	const refusal = " is outside the range of a double"
	for _, test := range []struct {
		name, body, want string
		args             []string
	}{
		{name: "1e400", args: field, body: `{"value":1e400}`, want: "number at $/value" + refusal},
		{name: "1e999", args: field, body: `{"value":1e999}`, want: "number at $/value" + refusal},
		{name: "-1e400", args: field, body: `{"value":-1e400}`, want: "number at $/value" + refusal},
		{name: "the first power of ten above the largest double", args: field, body: `{"value":1e309}`, want: "number at $/value" + refusal},
		{name: "a decimal that rounds up to infinity", args: field, body: `{"value":1.7976931348623159e308}`, want: "number at $/value" + refusal},
		{name: "four hundred digits", args: field, body: `{"value":1` + strings.Repeat("0", 400) + `}`, want: "number at $/value" + refusal},
		{name: "inside an array", args: field, body: `{"value":[1,-1e999]}`, want: "number at $/value/1" + refusal},
		{name: "inside an object", args: field, body: `{"value":{"amount":{"units":1E+400}}}`, want: "number at $/value/amount/units" + refusal},
		{name: "a field of update-item-fields", args: fields, body: `{"status-1":"ok","number-1":1e400}`, want: "number at $/number-1" + refusal},
		{name: "a create-item field", args: []string{"raw", "create-item", "--space-id", "1", "--board-id", "2"}, body: `{"title":"x","fields":{"number-1":1e400}}`, want: "number at $/fields/number-1" + refusal},
		{name: "a curated body", args: append(append([]string{"reactions-replace"}, item...), "--comment-id", "4"), body: `{"reactions":[{"value":1e400}]}`, want: "number at $/reactions/0/value" + refusal},
	} {
		file := filepath.Join(t.TempDir(), "body.json")
		if err := os.WriteFile(file, []byte(test.body), 0600); err != nil {
			t.Fatal(err)
		}
		for source, input := range map[string]struct{ flag, stdin string }{
			"inline": {flag: test.body}, "file": {flag: "@" + file}, "stdin": {flag: "@-", stdin: test.body},
		} {
			t.Run(test.name+" "+source, func(t *testing.T) {
				code, out, rec := runMalformed(t, input.stdin, append(test.args[:len(test.args):len(test.args)], "--body", input.flag)...)
				if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, test.want) {
					t.Fatalf("exit %d, %d request(s), sent %q, output %q", code, rec.calls.Load(), rec.rawBody, out)
				}
				// The refusal ends with the place: the number itself is never printed.
				if !strings.HasSuffix(out, ": "+test.want) {
					t.Fatalf("output does not end with the refusal: %q", out)
				}
			})
		}
	}

	// One entry of a bulk file refuses the whole file: the valid entry is not written either.
	for _, mode := range [][]string{nil, {"--dry-run"}} {
		t.Run(strings.Join(append([]string{"bulk entry"}, mode...), " "), func(t *testing.T) {
			batch := filepath.Join(t.TempDir(), "batch.json")
			entries := `[{"spaceId":1,"boardId":2,"itemId":3,"body":{"status-1":"ok"}},{"spaceId":1,"boardId":2,"itemId":4,"body":{"number-1":1e400}}]`
			if err := os.WriteFile(batch, []byte(entries), 0600); err != nil {
				t.Fatal(err)
			}
			code, out, rec := runMalformed(t, "", append([]string{"items-bulk-update", "--file", batch}, mode...)...)
			if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, "number at $/1/body/number-1"+refusal) {
				t.Fatalf("exit %d, %d request(s), output %q", code, rec.calls.Load(), out)
			}
		})
	}
}

// A finite number keeps the digits the caller wrote, whatever its spelling.
func TestAFiniteNumberIsSentAsWritten(t *testing.T) {
	args := []string{"raw", "update-item-field", "--space-id", "1", "--board-id", "2", "--item-id", "3", "--item-field-key", "number-1"}
	for _, number := range []string{
		"0", "-0", "1.0", "1E2", "100.00", "1e-400", "-1e-400", "4.9e-324",
		"1.7976931348623157e308", "-1.7976931348623157e308", "1.7976931348623158e308",
		"9007199254740993", "123456789012345678901234567890", "0.1000000000000000055511151231257827",
	} {
		t.Run(number, func(t *testing.T) {
			body := `{"value":[` + number + `]}`
			code, out, rec := runMalformed(t, "", append(args[:len(args):len(args)], "--body", body)...)
			if code != 0 || rec.calls.Load() != 1 || string(rec.rawBody) != body {
				t.Fatalf("exit %d, %d request(s), sent %q, want %q, output %q", code, rec.calls.Load(), rec.rawBody, body, out)
			}
		})
	}
}
