package plakydx

import (
	"encoding/json"
	"strings"
	"testing"
)

// unicodeEscapes spells the JSON escapes of the given UTF-16 code units.
func unicodeEscapes(units ...string) string {
	text := ""
	for _, unit := range units {
		text += `\` + "u" + unit
	}
	return text
}

// A JSON string is checked as written, because encoding/json repairs one that
// is not well-formed Unicode and the decoded value no longer shows it.
func TestParseBodyRefusesStringsThatAreNotWellFormedUnicode(t *testing.T) {
	cmd := helperCommand()
	u := unicodeEscapes
	const unpaired = " has an unpaired surrogate escape"
	const invalid = " is not valid UTF-8"
	for name, test := range map[string]struct{ body, want string }{
		"lone high":                        {`{"a":"x` + u("d800") + `y"}`, "string at $/a" + unpaired},
		"lone low":                         {`{"a":"x` + u("dc00") + `y"}`, "string at $/a" + unpaired},
		"last high alone":                  {`{"a":"` + u("DBFF") + `"}`, "string at $/a" + unpaired},
		"last low alone in mixed case":     {`{"a":"` + u("DfFf") + `"}`, "string at $/a" + unpaired},
		"high at the end of the string":    {`{"a":"x` + u("d83d") + `"}`, "string at $/a" + unpaired},
		"high then high":                   {`{"a":"` + u("d800", "d800") + `"}`, "string at $/a" + unpaired},
		"low then high":                    {`{"a":"` + u("dc00", "d800") + `"}`, "string at $/a" + unpaired},
		"high then another escape":         {`{"a":"` + u("d800", "0041") + `"}`, "string at $/a" + unpaired},
		"high then a literal character":    {`{"a":"` + u("d800") + `A"}`, "string at $/a" + unpaired},
		"high, escaped backslash, low":     {`{"a":"` + u("d800") + `\\` + u("dc00") + `"}`, "string at $/a" + unpaired},
		"escaped backslash then lone high": {`{"a":"\\` + u("d800") + `"}`, "string at $/a" + unpaired},
		"pair then lone high":              {`{"a":"` + u("d83d", "de00", "d83d") + `"}`, "string at $/a" + unpaired},
		"array element":                    {`{ "a" : [ "ok" , "` + u("dc00") + `" ] }`, "string at $/a/1" + unpaired},
		"root string":                      {`"` + u("d800") + `"`, "string at $" + unpaired},
		"property name":                    {`{"ok":1,"k` + u("d800") + `":2}`, "property name at $" + unpaired},
		"nested property name":             {`{"a":{"b":[{"` + u("dfff") + `":1}]}}`, "property name at $/a/b/0" + unpaired},
		"invalid byte":                     {"{\"a\":\"x\xffy\"}", "string at $/a" + invalid},
		"truncated sequence":               {"{\"a\":\"\xe6\x97\"}", "string at $/a" + invalid},
		"overlong encoding":                {"{\"a\":\"\xc0\xaf\"}", "string at $/a" + invalid},
		"surrogate encoded as bytes":       {"{\"a\":\"\xed\xa0\x80\"}", "string at $/a" + invalid},
		"invalid byte in a property name":  {"{\"a\":{\"k\xff\":1}}", "property name at $/a" + invalid},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := ParseBody(cmd, test.body)
			if err == nil || !strings.HasSuffix(err.Error(), ": "+test.want) {
				t.Fatalf("error = %v, want suffix %q", err, test.want)
			}
			// The refusal names the place and never the text.
			if strings.ContainsRune(err.Error(), 0xfffd) || strings.Contains(err.Error(), "x") {
				t.Fatalf("error echoes the string: %v", err)
			}
		})
	}

	replacement := string(rune(0xfffd))
	for name, test := range map[string]struct{ body, want string }{
		"pair":                                {`{"a":"` + u("d83d", "de00") + `"}`, `{"a":"😀"}`},
		"pair in upper case":                  {`{"a":"` + u("D83D", "DE00") + `"}`, `{"a":"😀"}`},
		"first and last pair":                 {`{"a":"` + u("d800", "dc00", "dbff", "dfff") + `"}`, `{"a":"` + string(rune(0x10000)) + string(rune(0x10ffff)) + `"}`},
		"literal astral character":            {`{"a":"😀"}`, `{"a":"😀"}`},
		"escaped backslash then text":         {`{"a":"\\ud800"}`, `{"a":"\\ud800"}`},
		"two escaped backslashes then text":   {`{"a":"\\\\ud800"}`, `{"a":"\\\\ud800"}`},
		"two escaped backslashes then a pair": {`{"a":"\\\\` + u("d83d", "de00") + `"}`, `{"a":"\\\\😀"}`},
		"string ending in a backslash":        {`{"a":"x\\","b":"y\\"}`, `{"a":"x\\","b":"y\\"}`},
		"escaped quote":                       {`{"a":"\"` + u("d83d", "de00") + `\""}`, `{"a":"\"😀\""}`},
		"replacement character as written":    {`{"a":"` + replacement + `"}`, `{"a":"` + replacement + `"}`},
		"replacement character escaped":       {`{"a":"` + u("fffd") + `"}`, `{"a":"` + replacement + `"}`},
		"each side of the surrogate range":    {`{"a":"` + u("d7ff", "e000") + `"}`, `{"a":"` + string(rune(0xd7ff)) + string(rune(0xe000)) + `"}`},
		"escaped control characters":          {`{"a":"` + u("0001") + `\n"}`, `{"a":"` + u("0001") + `\n"}`},
		"property name with a pair":           {` { "k` + u("d83d", "de00") + `" : [ "v" ] } `, `{"k😀":["v"]}`},
	} {
		t.Run(name, func(t *testing.T) {
			value, err := ParseBody(cmd, test.body)
			encoded, _ := json.Marshal(value)
			if err != nil || string(encoded) != test.want {
				t.Fatalf("decoded as %s (%v), want %s", encoded, err, test.want)
			}
		})
	}
}

// The media type goes into a multipart part header, where Go would rewrite a
// character outside printable ASCII as an RFC 2231 extended parameter.
func TestValidateUploadMetadataRefusesAMediaTypeOutsidePrintableASCII(t *testing.T) {
	for _, mediaType := range []string{"text/plain; note=\"é\"", "text/plain; note=\"日本\"", "text/plain; note=\"a\xffb\"", "text/pläin", "text/plain; note=\" \""} {
		if _, err := ValidateUploadMetadata("note.txt", mediaType); err == nil || err.Error() != "upload content type must use printable ASCII only" {
			t.Fatalf("%q: error = %v", mediaType, err)
		}
	}
	for given, want := range map[string]string{
		`text/plain; note="a b"`:                 `text/plain;note="a b"`,
		`TEXT/PLAIN; note="~!@#"`:                `text/plain;note="~!@#"`,
		`text/plain; note*=utf-8''%C3%A9`:        `text/plain;note*=utf-8''%C3%A9`,
		`text/plain; b=1; A=2`:                   `text/plain;b=1;a=2`,
		`text/plain; a=1; a=2`:                   `text/plain;a=1;a=2`,
		`text/plain; charset="utf-8"`:            `text/plain;charset="utf-8"`,
		`text/plain; title*0="a"; title*1="b"`:   `text/plain;title*0="a";title*1="b"`,
		`text/plain; n*=unknown''x; n*=utf-8''y`: `text/plain;n*=unknown''x;n*=utf-8''y`,
		`text/plain ; a="x;y\"z\\"`:              `text/plain;a="x;y\"z\\"`,
		` text/plain `:                           `text/plain`,
		`text/plain; a =  b  ; c = "d" `:         `text/plain;a=b;c="d"`,
	} {
		if got, err := ValidateUploadMetadata("note.txt", given); err != nil || got != want {
			t.Fatalf("%q = %q, %v; want %q", given, got, err, want)
		}
	}
	for _, given := range []string{
		" ", "text", "/plain", "text/", "text/plain/x", "text /plain", "text/ plain", "a(b/c", "a[b/c", "a]b/c", `a\b/c`, "a{b/c", "a}b/c", "text/a[b", "text/plain; a[b]=1", "text/plain; a={b}", "text/plain;", "text/plain; a", "text/plain; =1",
		"text/plain; a=", "text/plain; a b=1", "text/plain; a=b c", `text/plain; a="b`, `text/plain; a="b\"`, `text/plain; a="b"c"d"`, "text/plain,text/html",
	} {
		if got, err := ValidateUploadMetadata("note.txt", given); err == nil || err.Error() != "upload content type must be a valid media type" {
			t.Fatalf("%q = %q, %v; want a refusal", given, got, err)
		}
	}
}
