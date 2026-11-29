package plakysdk

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// Do is the one place every request passes, so it refuses text no encoder can
// send as written whatever the caller checked before.
func TestDoRefusesMalformedTextBeforeAnyRequest(t *testing.T) {
	const bad = "a\xffb"
	replacement := string(rune(0xfffd))
	requests, dispatched := 0, 0
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		requests++
		return jsonResponse(http.StatusOK, `{}`), nil
	})).WithWriteDispatchObserver(func() { dispatched++ })
	upload := func(fileName, contentType, fieldName string) *MultipartFileBody {
		return &MultipartFileBody{FileName: fileName, ContentType: contentType, FieldName: fieldName, Reader: strings.NewReader("x")}
	}

	for name, test := range map[string]struct {
		req  Request
		want string
	}{
		"path":                    {Request{Path: "/fields/" + url.PathEscape(bad)}, "request path is not valid UTF-8"},
		"query value":             {Request{Query: url.Values{"emails": {"ok", bad}}}, `query parameter "emails" is not valid UTF-8`},
		"query name":              {Request{Query: url.Values{bad: {"ok"}}}, "a query parameter name is not valid UTF-8"},
		"idempotency key bytes":   {Request{Idempotency: bad}, "idempotency key must use printable ASCII only"},
		"idempotency key Latin-1": {Request{Idempotency: "é"}, "idempotency key must use printable ASCII only"},
		"idempotency key newline": {Request{Idempotency: "a\nb"}, "idempotency key must use printable ASCII only"},
		"idempotency key tab":     {Request{Idempotency: "a\tb"}, "idempotency key must use printable ASCII only"},
		"multipart file name":     {Request{Multipart: upload(bad, "text/plain", "file")}, "multipart file name is not valid UTF-8"},
		"multipart content type":  {Request{Multipart: upload("a.txt", `text/plain; note="é"`, "file")}, "multipart content type and field name must use printable ASCII only"},
		"multipart field name":    {Request{Multipart: upload("a.txt", "text/plain", "f\xff")}, "multipart content type and field name must use printable ASCII only"},
		"body string":             {Request{JSONBody: map[string]any{"a": []any{"ok", map[string]any{"b/c": bad}}}}, "JSON body string at $/a/1/b~1c is not valid UTF-8"},
		"body property name":      {Request{JSONBody: map[string]any{"a": map[string]any{bad: 1, "ok": 2}}}, "JSON body property name at $/a is not valid UTF-8"},
		"body typed slice":        {Request{JSONBody: map[string]any{"a": []string{"ok", bad}}}, "JSON body string at $/a/1 is not valid UTF-8"},
		"body typed map":          {Request{JSONBody: map[string]any{"a": map[string]string{"k": bad}}}, "JSON body string at $/a/k is not valid UTF-8"},
		"body struct":             {Request{JSONBody: struct{ Title *string }{&[]string{bad}[0]}}, "JSON body string at $/Title is not valid UTF-8"},
		"sensitive output":        {Request{SensitiveOutput: true, Query: url.Values{"q": {bad}}}, `query parameter "q" is not valid UTF-8`},
	} {
		t.Run(name, func(t *testing.T) {
			for _, method := range []string{http.MethodGet, http.MethodPost} {
				req := test.req
				req.Method = method
				if req.Path == "" {
					req.Path = "/v1/public/fixture"
				}
				err := client.Do(t.Context(), req, nil)
				if err == nil || err.Error() != test.want || requests != 0 || dispatched != 0 {
					t.Fatalf("%s: error = %v, %d request(s), %d dispatch(es)", method, err, requests, dispatched)
				}
				if IsRequestFailure(err) || strings.Contains(err.Error(), bad) || strings.Contains(err.Error(), replacement) {
					t.Fatalf("%s: %v is a request failure or echoes the value", method, err)
				}
			}
		})
	}

	// Well-formed text passes, U+FFFD the caller wrote and raw bytes included.
	var sent *http.Request
	client = testClient(t, roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		sent = req
		return jsonResponse(http.StatusOK, `{}`), nil
	}))
	body := map[string]any{"a": "😀" + replacement, "b": []byte{0xff}, "c": []json.Number{"1"}, "d": nil, "é": true}
	err := client.Do(t.Context(), Request{
		Method: http.MethodPost, Path: "/fields/" + url.PathEscape("ключ"), Query: url.Values{"q": {"é😀"}},
		Idempotency: "order 42 ~", JSONBody: body,
	}, nil)
	if err != nil || sent == nil || sent.URL.EscapedPath() != "/fields/%D0%BA%D0%BB%D1%8E%D1%87" || sent.URL.Query().Get("q") != "é😀" || sent.Header.Get("Idempotency-Key") != "order 42 ~" {
		t.Fatalf("error = %v, request %+v", err, sent)
	}
	if normalized, err := (BodySchema{Required: true}).Normalize(body); err != nil || len(normalized.(map[string]any)) != len(body) {
		t.Fatalf("Normalize = %v, %v", normalized, err)
	}
	if _, err := (BodySchema{Required: true}).Normalize(map[string]any{"a": map[string]any{"b": bad}}); err == nil || err.Error() != "JSON body string at $/a/b is not valid UTF-8" {
		t.Fatalf("Normalize error = %v", err)
	}
}

// A header value with a control character never leaves the transport. It is
// refused before the write-dispatch observer runs, so the failure is not
// reported as a write that may have been applied.
func TestHeaderControlCharacterIsNotCountedAsADispatchedWrite(t *testing.T) {
	requests, dispatched := 0, 0
	client, err := New(ClientOptions{APIKey: "fixture", ServerURL: "https://example.test", UserAgent: "agent\nX-Injected: 1",
		HTTPClient: &http.Client{Transport: roundTripperFunc(func(*http.Request) (*http.Response, error) {
			requests++
			return jsonResponse(http.StatusOK, `{}`), nil
		})}})
	if err != nil {
		t.Fatal(err)
	}
	err = client.WithWriteDispatchObserver(func() { dispatched++ }).Do(t.Context(), Request{Method: http.MethodPost, Path: "/write", JSONBody: map[string]any{}}, nil)
	if err == nil || !strings.Contains(err.Error(), "request header User-Agent has a control character") || requests != 0 || dispatched != 0 || IsRequestFailure(err) {
		t.Fatalf("error = %v, %d request(s), %d dispatch(es)", err, requests, dispatched)
	}
}
