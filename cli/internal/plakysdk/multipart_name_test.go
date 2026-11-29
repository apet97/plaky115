package plakysdk

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

// A multipart file name is written the way fetch writes it: raw UTF-8 in a
// quoted filename, with a double quote, CR and LF percent-encoded. RFC 7578
// section 4.2 rules out the filename* form mime.FormatMediaType produces.
func TestMultipartFileNameIsWrittenInTheFormFetchSends(t *testing.T) {
	for name, want := range map[string]string{
		"report.pdf":      `form-data; name="file"; filename="report.pdf"`,
		"résumé.pdf":      `form-data; name="file"; filename="résumé.pdf"`,
		"日本語 😀.txt":       `form-data; name="file"; filename="日本語 😀.txt"`,
		`we"ird.txt`:      `form-data; name="file"; filename="we%22ird.txt"`,
		"a b;c=d.txt":     `form-data; name="file"; filename="a b;c=d.txt"`,
		"100%25.txt":      `form-data; name="file"; filename="100%25.txt"`,
		"a\rb\nc.txt":     `form-data; name="file"; filename="a%0Db%0Ac.txt"`,
		`back\slash.txt`:  `form-data; name="file"; filename="back\slash.txt"`,
		"tab\there.txt":   "form-data; name=\"file\"; filename=\"tab\there.txt\"",
		"utf-8''name.txt": `form-data; name="file"; filename="utf-8''name.txt"`,
	} {
		t.Run(name, func(t *testing.T) {
			var raw []byte
			client := testClient(t, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
				raw, _ = io.ReadAll(request.Body)
				return jsonResponse(http.StatusCreated, `{}`), nil
			}))
			err := client.Do(t.Context(), Request{Method: http.MethodPost, Path: "/multipart", Multipart: &MultipartFileBody{
				FileName: name, ContentType: `text/plain; note="a b"`, Reader: strings.NewReader("contents"),
			}}, new(any))
			if err != nil {
				t.Fatal(err)
			}
			lines := strings.Split(string(raw), "\r\n")
			if len(lines) < 6 || lines[1] != "Content-Disposition: "+want || lines[2] != `Content-Type: text/plain; note="a b"` || lines[3] != "" || lines[4] != "contents" {
				t.Fatalf("part = %q", lines)
			}
		})
	}
}
