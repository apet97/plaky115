package cli

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// invalidUTF8 is a string no encoder can send as written: 0xFF is not UTF-8.
// loneSurrogate is the other spelling of the same defect, as JSON text.
const (
	invalidUTF8   = "a\xffb"
	loneSurrogate = `a\ud800b`
	replacement   = string(rune(0xfffd))
)

// escaped spells the JSON \u escapes of the given UTF-16 code units.
func escaped(units ...string) string {
	text := ""
	for _, unit := range units {
		text += `\` + "u" + unit
	}
	return text
}

// runMalformed runs the CLI against a loopback fixture and returns the process
// exit status, the output and the fixture's recording.
func runMalformed(t *testing.T, stdin string, args ...string) (int, string, *rawRecording) {
	t.Helper()
	server, rec := rawRecorder(t)
	defer server.Close()
	sent := false
	root, _, err := newRootCommand(nil, func() { sent = true })
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	root.SetOut(&out)
	root.SetErr(&out)
	root.SetIn(strings.NewReader(stdin))
	root.SetArgs(append([]string{"--api-key", "ci-stub", "--server-url", server.URL}, args...))
	err = root.Execute()
	if err != nil {
		out.WriteString(err.Error())
	}
	return exitCode(err, sent && !definiteRejection(err)), out.String(), rec
}

// Text that is not well-formed Unicode is refused before any request, wherever
// it would reach the wire. encoding/json and net/url would otherwise repair it
// or send its raw bytes, and the API would store something the caller did not
// write.
func TestTextThatIsNotWellFormedUnicodeIsRefusedBeforeAnyRequest(t *testing.T) {
	location := []string{"--space-id", "1", "--board-id", "2"}
	item := append(location[:len(location):len(location)], "--item-id", "3")
	raw := func(command string, ids []string, more ...string) []string {
		return append(append([]string{"raw", command}, ids...), more...)
	}
	curated := func(command string, ids []string, more ...string) []string {
		return append(append([]string{command}, ids...), more...)
	}
	upload := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(upload, []byte("contents"), 0600); err != nil {
		t.Fatal(err)
	}
	bulk := func(body string) string {
		path := filepath.Join(t.TempDir(), "batch.json")
		batch := `[{"spaceId":1,"boardId":2,"itemId":3,"body":{"status-1":"ok"}},{"spaceId":1,"boardId":2,"itemId":4,"body":` + body + `}]`
		if err := os.WriteFile(path, []byte(batch), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}

	for _, test := range []struct {
		name, body, want string
		args             []string
	}{
		// A JSON body: an escape that is half of a surrogate pair.
		{name: "group title", args: raw("create-item-group", location), body: `{"title":"` + loneSurrogate + `","color":"#123456"}`, want: "string at $/title has an unpaired surrogate escape"},
		{name: "comment text", args: raw("create-item-comment", item), body: `{"text":"a\ud800"}`, want: "string at $/text has an unpaired surrogate escape"},
		{name: "rename name", args: raw("update-item-file", item, "--item-file-id", "4"), body: `{"name":"` + loneSurrogate + `"}`, want: "string at $/name has an unpaired surrogate escape"},
		{name: "field value", args: raw("update-item-field", item, "--item-field-key", "status-1"), body: `{"value":["ok","\udc00"]}`, want: "string at $/value/1 has an unpaired surrogate escape"},
		{name: "property name", args: raw("update-item-fields", item), body: `{"status-1":"ok","k\ud800":1}`, want: "property name at $ has an unpaired surrogate escape"},
		{name: "nested property name", args: raw("update-item-field", item, "--item-field-key", "status-1"), body: `{"value":{"\udfff":1}}`, want: "property name at $/value has an unpaired surrogate escape"},
		{name: "curated reactions body", args: curated("reactions-replace", item, "--comment-id", "4"), body: `{"reactions":[{"value":"\ud83d"}]}`, want: "string at $/reactions/0/value has an unpaired surrogate escape"},
		// A JSON body: bytes that are not UTF-8.
		{name: "comment text bytes", args: raw("create-item-comment", item), body: `{"text":"` + invalidUTF8 + `"}`, want: "string at $/text is not valid UTF-8"},
		{name: "property name bytes", args: raw("update-item-fields", item), body: "{\"k\xff\":1}", want: "property name at $ is not valid UTF-8"},
	} {
		file := filepath.Join(t.TempDir(), "body.json")
		if err := os.WriteFile(file, []byte(test.body), 0600); err != nil {
			t.Fatal(err)
		}
		for source, input := range map[string]struct{ flag, stdin string }{
			"inline": {flag: test.body}, "file": {flag: "@" + file}, "stdin": {flag: "@-", stdin: test.body},
		} {
			for _, mode := range [][]string{nil, {"--dry-run"}} {
				if mode != nil && test.args[0] == "raw" {
					continue
				}
				t.Run(strings.Join(append([]string{test.name, source}, mode...), " "), func(t *testing.T) {
					args := append(append(test.args[:len(test.args):len(test.args)], "--body", input.flag), mode...)
					code, out, rec := runMalformed(t, input.stdin, args...)
					if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, test.want) {
						t.Fatalf("exit %d, %d request(s), sent %q, output %q", code, rec.calls.Load(), rec.rawBody, out)
					}
				})
			}
		}
	}

	for _, test := range []struct {
		name, want string
		args       []string
	}{
		// One entry of a bulk file: nothing is written, the valid entry included.
		{name: "bulk entry escape", args: []string{"items-bulk-update", "--file", bulk(`{"status-1":"` + loneSurrogate + `"}`)}, want: "string at $/1/body/status-1 has an unpaired surrogate escape"},
		{name: "bulk entry bytes", args: []string{"items-bulk-update", "--file", bulk(`{"status-1":"` + invalidUTF8 + `"}`)}, want: "string at $/1/body/status-1 is not valid UTF-8"},
		{name: "bulk entry dry run", args: []string{"items-bulk-update", "--dry-run", "--file", bulk(`{"k\udc00":1}`)}, want: "property name at $/1/body has an unpaired surrogate escape"},
		// A flag value that becomes a body property.
		{name: "group title flag", args: curated("item-groups-create", location, "--title", invalidUTF8, "--color", "#123456"), want: "--title must contain 1 to 255 Unicode characters"},
		{name: "group title flag dry run", args: curated("item-groups-create", location, "--title", invalidUTF8, "--color", "#123456", "--dry-run"), want: "--title must contain 1 to 255 Unicode characters"},
		{name: "group ranking flag", args: curated("item-groups-create", location, "--title", "ok", "--color", "#123456", "--ranking", invalidUTF8), want: "JSON body string at $/ranking is not valid UTF-8"},
		{name: "item title flag", args: curated("items-create-simple", location, "--title", invalidUTF8), want: "JSON body string at $/title is not valid UTF-8"},
		{name: "item title flag dry run", args: curated("items-create-simple", location, "--title", invalidUTF8, "--dry-run"), want: "JSON body string at $/title is not valid UTF-8"},
		{name: "comment text flag", args: curated("comments-add", item, "--text", invalidUTF8), want: "JSON body string at $/text is not valid UTF-8"},
		{name: "comment text flag dry run", args: curated("comments-add", item, "--text", invalidUTF8, "--dry-run"), want: "JSON body string at $/text is not valid UTF-8"},
		// A query value and a path segment.
		{name: "query value", args: []string{"raw", "list-users", "--emails", "ok@example.com", "--emails", invalidUTF8}, want: `query parameter "emails" is not valid UTF-8`},
		{name: "path segment", args: raw("update-item-field", item, "--item-field-key", invalidUTF8, "--body", `{"value":1}`), want: "request path is not valid UTF-8"},
		// Upload metadata.
		{name: "upload file name", args: curated("item-files-upload", item, "--file", upload, "--filename", invalidUTF8), want: "upload filename must be a safe UTF-8 name"},
		{name: "raw upload file name", args: raw("upload-item-file", item, "--file", upload, "--filename", invalidUTF8), want: "upload filename must be a safe UTF-8 name"},
		{name: "upload file name from the path", args: curated("item-files-upload", item, "--file", filepath.Join(filepath.Dir(upload), invalidUTF8)), want: "upload filename must be a safe UTF-8 name"},
		{name: "media type parameter bytes", args: curated("item-files-upload", item, "--file", upload, "--content-type", "text/plain; note=\"a\xffb\""), want: "upload content type must use printable ASCII only"},
		{name: "media type parameter non-ASCII", args: curated("item-files-upload", item, "--file", upload, "--content-type", `text/plain; note="é"`), want: "upload content type must use printable ASCII only"},
		{name: "raw media type parameter non-ASCII", args: raw("upload-item-file", item, "--file", upload, "--content-type", `text/plain; note="日本"`), want: "upload content type must use printable ASCII only"},
		// The Idempotency-Key header.
		{name: "idempotency key bytes", args: curated("items-move-to-group", item, "--item-group-id", "4", "--idempotency-key", invalidUTF8), want: "--idempotency-key must use printable ASCII only"},
		{name: "idempotency key newline", args: curated("items-move-to-group", item, "--item-group-id", "4", "--idempotency-key", "a\nb"), want: "--idempotency-key must use printable ASCII only"},
		{name: "idempotency key DEL", args: curated("items-move-to-group", item, "--item-group-id", "4", "--idempotency-key", "a\x7fb"), want: "--idempotency-key must use printable ASCII only"},
		{name: "idempotency key Latin-1", args: curated("items-move-to-group", item, "--item-group-id", "4", "--idempotency-key", "é"), want: "--idempotency-key must use printable ASCII only"},
		{name: "idempotency key CJK", args: curated("item-groups-create", location, "--title", "ok", "--color", "#123456", "--idempotency-key", "日本"), want: "--idempotency-key must use printable ASCII only"},
		{name: "raw idempotency key", args: raw("create-item-comment", item, "--body", `{"text":"ok"}`, "--idempotency-key", "é"), want: "--idempotency-key must use printable ASCII only"},
		{name: "upload idempotency key", args: curated("item-files-upload", item, "--file", upload, "--idempotency-key", "a\nb"), want: "--idempotency-key must use printable ASCII only"},
	} {
		t.Run(test.name, func(t *testing.T) {
			code, out, rec := runMalformed(t, "", test.args...)
			if code != ExitError || rec.calls.Load() != 0 || !strings.Contains(out, test.want) {
				t.Fatalf("exit %d, %d request(s), path %q, query %q, key %q, sent %q, output %q",
					code, rec.calls.Load(), rec.escapedPath, rec.query, rec.idempotency, rec.rawBody, out)
			}
			// The refusal names the place, never the value.
			for _, value := range []string{invalidUTF8, "a" + replacement + "b", "é", "日本"} {
				if strings.Contains(out, value) {
					t.Fatalf("output echoes the refused value: %q", out)
				}
			}
		})
	}
}

// Well-formed text is sent byte for byte: a correctly paired escape, U+FFFD the
// caller wrote, an escaped control character, a backslash followed by text that
// only looks like an escape, and characters outside the basic plane.
func TestWellFormedTextIsSentAsWritten(t *testing.T) {
	item := []string{"--space-id", "1", "--board-id", "2", "--item-id", "3"}
	upload := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(upload, []byte("contents"), 0600); err != nil {
		t.Fatal(err)
	}
	comment := func(text string) []string {
		return append(append([]string{"raw", "create-item-comment"}, item...), "--body", `{"text":"`+text+`"}`)
	}
	for _, test := range []struct {
		name string
		args []string
		sent func(*rawRecording) string
		want string
	}{
		{name: "paired escape", args: comment(escaped("d83d", "de00")), want: `{"text":"😀"}`},
		{name: "paired escape in upper case", args: comment(escaped("D83D", "DE00")), want: `{"text":"😀"}`},
		{name: "astral character", args: comment(`😀`), want: `{"text":"😀"}`},
		{name: "replacement character written by the caller", args: comment(replacement), want: `{"text":"` + replacement + `"}`},
		{name: "replacement character escaped by the caller", args: comment(escaped("fffd")), want: `{"text":"` + replacement + `"}`},
		{name: "backslash before text that looks like an escape", args: comment(`\\ud800`), want: `{"text":"\\ud800"}`},
		{name: "two backslashes before such text", args: comment(`\\\\ud800`), want: `{"text":"\\\\ud800"}`},
		{name: "escaped control characters", args: comment(`a\u0001\n\tb`), want: `{"text":"a\u0001\n\tb"}`},
		{name: "characters on both sides of the surrogate range", args: comment(escaped("d7ff", "e000")), want: `{"text":"` + string(rune(0xd7ff)) + string(rune(0xe000)) + `"}`},
		{name: "property name with a paired escape", args: append(append([]string{"raw", "update-item-fields"}, item...), "--body", `{"k`+escaped("d83d", "de00")+`":"v"}`), want: `{"k😀":"v"}`},
		{name: "title flag", args: []string{"item-groups-create", "--space-id", "1", "--board-id", "2", "--title", "résumé 😀 " + replacement, "--color", "#123456"}, want: `{"color":"#123456","title":"résumé 😀 ` + replacement + `"}`},
		{name: "query value", args: []string{"raw", "list-users", "--emails", "é😀@example.com"},
			sent: func(rec *rawRecording) string { return strings.Join(rec.query["emails"], ",") }, want: "é😀@example.com"},
		{name: "path segment", args: append(append([]string{"raw", "update-item-field"}, item...), "--item-field-key", "ключ 😀", "--body", `{"value":1}`),
			sent: func(rec *rawRecording) string { return rec.escapedPath },
			want: "/v1/public/spaces/1/boards/2/items/3/fields/%D0%BA%D0%BB%D1%8E%D1%87%20%F0%9F%98%80"},
		{name: "idempotency key", args: append(append([]string{"items-move-to-group"}, item...), "--item-group-id", "4", "--idempotency-key", "order 42 ~!"),
			sent: func(rec *rawRecording) string { return rec.idempotency }, want: "order 42 ~!"},
		{name: "media type with a quoted parameter", args: append(append([]string{"item-files-upload"}, item...), "--file", upload, "--content-type", `text/plain; note="a b"`),
			sent: func(rec *rawRecording) string { return rec.multipart.contentType }, want: `text/plain;note="a b"`},
	} {
		t.Run(test.name, func(t *testing.T) {
			code, out, rec := runMalformed(t, "", test.args...)
			sent := string(rec.rawBody)
			if test.sent != nil && rec.calls.Load() == 1 {
				sent = test.sent(rec)
			}
			if code != 0 || rec.calls.Load() != 1 || sent != test.want {
				t.Fatalf("exit %d, %d request(s), sent %q, want %q, output %q", code, rec.calls.Load(), sent, test.want, out)
			}
		})
	}
}
