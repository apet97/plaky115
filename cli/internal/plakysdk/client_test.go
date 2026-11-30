package plakysdk

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestClientDoReturnsResponseReadError(t *testing.T) {
	readErr := errors.New("fixture read failure")
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       &errorReadCloser{err: readErr},
		}, nil
	}))
	var out any
	err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/read-error"}, &out)
	if !errors.Is(err, readErr) {
		t.Fatalf("error = %v, want wrapped read error", err)
	}
	if !strings.Contains(err.Error(), "GET /read-error") {
		t.Fatalf("missing operation context: %v", err)
	}
}

func TestClientDoNormalizesLargeJSONNumberToExactString(t *testing.T) {
	const payload = `{"id":9007199254740993123}`
	client := serverClient(t, http.StatusOK, payload, "")
	var out map[string]any
	if err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/large"}, &out); err != nil {
		t.Fatal(err)
	}
	number, ok := out["id"].(string)
	if !ok || number != "9007199254740993123" {
		t.Fatalf("id = %#v", out["id"])
	}
	reencoded, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	if string(reencoded) != `{"id":"9007199254740993123"}` {
		t.Fatalf("round trip = %s", reencoded)
	}
}

func TestGeneratedOperationsRejectInvalidIDsBeforeNetwork(t *testing.T) {
	requests := 0
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		requests++
		return jsonResponse(http.StatusOK, `{}`), nil
	}))
	for _, id := range []string{"-1", "01", "9223372036854775808"} {
		if _, err := client.GetSpace(context.Background(), GetSpaceOptions{SpaceId: id}); err == nil {
			t.Fatalf("GetSpace(%q) succeeded", id)
		}
	}
	if requests != 0 {
		t.Fatalf("invalid IDs made %d requests", requests)
	}
}

func TestBodySchemaNormalize(t *testing.T) {
	if body, err := (BodySchema{}).Normalize(nil); err != nil || body != nil {
		t.Fatalf("optional nil body = %v, %v", body, err)
	}
	for _, body := range []any{nil, []any{}, "x"} {
		if _, err := (BodySchema{Required: true}).Normalize(body); err == nil {
			t.Fatalf("body %#v unexpectedly accepted", body)
		}
	}
	if _, err := (BodySchema{Required: true}).Normalize(map[string]any{}); err != nil {
		t.Fatalf("open object rejected: %v", err)
	}

	schema := BodySchema{Required: true, Fields: []BodyField{
		{Name: "title", Required: true, Kind: BodyString, MinLength: 1, MaxLength: 3},
		{Name: "color", Required: true, Kind: BodyString},
		{Name: "payload", Required: true},
		{Name: "groupId", Kind: BodyID},
	}}
	valid := func(overrides map[string]any) map[string]any {
		body := map[string]any{"title": "abc", "color": "", "payload": nil}
		for name, value := range overrides {
			body[name] = value
		}
		return body
	}
	for name, test := range map[string]struct {
		body    map[string]any
		wantErr string
	}{
		"minimal":                {body: valid(nil)},
		"three astral":           {body: valid(map[string]any{"title": "\U0001F600\U0001F600\U0001F600"})},
		"four astral":            {body: valid(map[string]any{"title": "\U0001F600\U0001F600\U0001F600\U0001F600"}), wantErr: `"title" must have at most 3`},
		"three two-byte":         {body: valid(map[string]any{"title": "ééé"})},
		"empty title":            {body: valid(map[string]any{"title": ""}), wantErr: `"title" must have at least 1`},
		"numeric title":          {body: valid(map[string]any{"title": json.Number("5")}), wantErr: `"title" must be a string`},
		"null color":             {body: valid(map[string]any{"color": nil}), wantErr: `"color" must be a string`},
		"missing payload":        {body: map[string]any{"title": "abc", "color": ""}, wantErr: `"payload" is required`},
		"missing title":          {body: map[string]any{"color": "", "payload": 1}, wantErr: `"title" is required`},
		"null ID":                {body: valid(map[string]any{"groupId": nil}), wantErr: `"groupId" must be a non-negative int64 ID`},
		"text ID":                {body: valid(map[string]any{"groupId": "abc"}), wantErr: `"groupId" must be`},
		"padded ID":              {body: valid(map[string]any{"groupId": "01"}), wantErr: `"groupId" must be`},
		"boolean ID":             {body: valid(map[string]any{"groupId": true}), wantErr: `"groupId" must be`},
		"array ID":               {body: valid(map[string]any{"groupId": []any{json.Number("5")}}), wantErr: `"groupId" must be`},
		"object ID":              {body: valid(map[string]any{"groupId": map[string]any{}}), wantErr: `"groupId" must be`},
		"negative ID":            {body: valid(map[string]any{"groupId": json.Number("-1")}), wantErr: `"groupId" must be`},
		"fractional ID":          {body: valid(map[string]any{"groupId": json.Number("1.5")}), wantErr: `"groupId" must be`},
		"overflowing ID":         {body: valid(map[string]any{"groupId": json.Number("9223372036854775808")}), wantErr: `"groupId" must be`},
		"overflowing string ID":  {body: valid(map[string]any{"groupId": "9223372036854775808"}), wantErr: `"groupId" must be`},
		"infinite ID":            {body: valid(map[string]any{"groupId": json.Number("1e400")}), wantErr: `"groupId" must be`},
		"inexact fractional ID":  {body: valid(map[string]any{"groupId": json.Number("9007199254740993.0")}), wantErr: `"groupId" must be`},
		"exponent above safe ID": {body: valid(map[string]any{"groupId": json.Number("1e16")}), wantErr: `"groupId" must be`},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := schema.Normalize(test.body)
			if test.wantErr == "" && err != nil || test.wantErr != "" && (err == nil || !strings.Contains(err.Error(), test.wantErr)) {
				t.Fatalf("error = %v, want %q", err, test.wantErr)
			}
		})
	}

	for given, want := range map[any]string{
		"0": "0", "5": "5", "9223372036854775807": "9223372036854775807",
		json.Number("0"): "0", json.Number("9007199254740993"): "9007199254740993",
		json.Number("9223372036854775807"): "9223372036854775807",
		json.Number("1.0"):                 "1", json.Number("1e3"): "1000", json.Number("-0"): "0", json.Number("-0.0"): "0",
		json.Number("0.5e1"): "5", json.Number("9007199254740991.0"): "9007199254740991",
	} {
		body := valid(map[string]any{"groupId": given})
		normalized, err := schema.Normalize(body)
		if err != nil {
			t.Fatalf("ID %#v: %v", given, err)
		}
		if body["groupId"] != given {
			t.Fatalf("ID %#v: the caller's body was modified to %#v", given, body["groupId"])
		}
		encoded, err := json.Marshal(normalized.(map[string]any)["groupId"])
		if err != nil || string(encoded) != want {
			t.Fatalf("ID %#v was sent as %s (%v), want %s", given, encoded, err, want)
		}
	}
}

// The two body descriptors beyond scalar properties: an array of int64 IDs
// (request.idArrayProperties) and a stored file name (request.fileNameProperties).
func TestBodySchemaIDArraysAndFileNames(t *testing.T) {
	schema := BodySchema{Required: true, Fields: []BodyField{
		{Name: "userIds", Required: true, Kind: BodyIDArray},
		{Name: "watchers", Kind: BodyIDArray},
		{Name: "name", Kind: BodyString, MinLength: 1, MaxLength: 255, FileName: true},
	}}
	// decode reads JSON text as the CLI reads a --body value.
	decode := func(text string) map[string]any {
		t.Helper()
		decoder := json.NewDecoder(strings.NewReader(text))
		decoder.UseNumber()
		var body map[string]any
		if err := decoder.Decode(&body); err != nil {
			t.Fatalf("%s: %v", text, err)
		}
		return body
	}
	send := func(body any) string {
		t.Helper()
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded)
	}

	for given, want := range map[string]string{
		`{"userIds":[]}`:                                            `{"userIds":[]}`,
		`{"userIds":[5]}`:                                           `{"userIds":[5]}`,
		`{"userIds":[0]}`:                                           `{"userIds":[0]}`,
		`{"userIds":["5"]}`:                                         `{"userIds":[5]}`,
		`{"userIds":[5,5]}`:                                         `{"userIds":[5,5]}`,
		`{"userIds":[5,"5"]}`:                                       `{"userIds":[5,5]}`,
		`{"userIds":[7,5,6]}`:                                       `{"userIds":[7,5,6]}`,
		`{"userIds":["9223372036854775807"]}`:                       `{"userIds":[9223372036854775807]}`,
		`{"userIds":[9223372036854775807]}`:                         `{"userIds":[9223372036854775807]}`,
		`{"userIds":[9007199254740993]}`:                            `{"userIds":[9007199254740993]}`,
		`{"userIds":["9007199254740993",1]}`:                        `{"userIds":[9007199254740993,1]}`,
		`{"userIds":[1.0,1e3,-0]}`:                                  `{"userIds":[1,1000,0]}`,
		`{"userIds":[],"watchers":["7"]}`:                           `{"userIds":[],"watchers":[7]}`,
		`{"userIds":[],"other":["x",null]}`:                         `{"other":["x",null],"userIds":[]}`,
		`{"userIds":[],"name":"résumé 日本語.txt"}`:                    `{"name":"résumé 日本語.txt","userIds":[]}`,
		`{"userIds":[],"name":"..."}`:                               `{"name":"...","userIds":[]}`,
		`{"userIds":[],"name":".hidden"}`:                           `{"name":".hidden","userIds":[]}`,
		`{"userIds":[],"name":"` + strings.Repeat("é", 127) + `a"}`: `{"name":"` + strings.Repeat("é", 127) + `a","userIds":[]}`,
	} {
		body := decode(given)
		normalized, err := schema.Normalize(body)
		if err != nil || send(normalized) != want {
			t.Fatalf("%s was sent as %s (%v), want %s", given, send(normalized), err, want)
		}
		// The client method applies the schema to what the command already
		// normalized, so a second pass must change nothing.
		again, err := schema.Normalize(normalized)
		if err != nil || send(again) != want {
			t.Fatalf("%s: a second pass gave %s (%v)", given, send(again), err)
		}
		if send(body) != send(decode(given)) {
			t.Fatalf("%s: the caller's body was modified to %s", given, send(body))
		}
	}

	const array = `"userIds" must be an array of non-negative int64 IDs`
	for given, wantErr := range map[string]string{
		`{}`:                                  `"userIds" is required`,
		`{"userIds":null}`:                    array,
		`{"userIds":"5"}`:                     array,
		`{"userIds":5}`:                       array,
		`{"userIds":true}`:                    array,
		`{"userIds":{"0":5}}`:                 array,
		`{"userIds":[null]}`:                  array,
		`{"userIds":[true]}`:                  array,
		`{"userIds":[[5]]}`:                   array,
		`{"userIds":[{"id":5}]}`:              array,
		`{"userIds":["abc"]}`:                 array,
		`{"userIds":["01"]}`:                  array,
		`{"userIds":[""]}`:                    array,
		`{"userIds":["-1"]}`:                  array,
		`{"userIds":["+1"]}`:                  array,
		`{"userIds":[" 5"]}`:                  array,
		`{"userIds":[-1]}`:                    array,
		`{"userIds":[1.5]}`:                   array,
		`{"userIds":[1e400]}`:                 array,
		`{"userIds":[9007199254740993.0]}`:    array,
		`{"userIds":[9223372036854775808]}`:   array,
		`{"userIds":["9223372036854775808"]}`: array,
		`{"userIds":[5,"abc"]}`:               array,
		`{"userIds":[],"watchers":null}`:      `"watchers" must be an array of non-negative int64 IDs`,
		`{"userIds":[],"watchers":[1.5]}`:     `"watchers" must be an array of non-negative int64 IDs`,
		`{"userIds":[],"name":""}`:            `"name" must have at least 1 character(s)`,
		`{"userIds":[],"name":5}`:             `"name" must be a string`,
		`{"userIds":[],"name":"."}`:           `"name" must not be a dot segment`,
		`{"userIds":[],"name":".."}`:          `"name" must not be a dot segment`,
		`{"userIds":[],"name":"a/b"}`:         `"name" must be a safe UTF-8 name of at most 255 bytes`,
		`{"userIds":[],"name":"a\\b"}`:        `"name" must be a safe UTF-8 name of at most 255 bytes`,
		`{"userIds":[],"name":"a\u0001b"}`:    `"name" must not contain control characters`,
		`{"userIds":[],"name":"a\nb"}`:        `"name" must not contain control characters`,
		`{"userIds":[],"name":"a\u007fb"}`:    `"name" must not contain control characters`,
		`{"userIds":[],"name":"a\u009fb"}`:    `"name" must not contain control characters`,
		`{"userIds":[],"name":"` + strings.Repeat("é", 128) + `"}`:          `"name" must be a safe UTF-8 name of at most 255 bytes`,
		`{"userIds":[],"name":"` + strings.Repeat("\U0001F600", 255) + `"}`: `"name" must be a safe UTF-8 name of at most 255 bytes`,
		`{"userIds":[],"name":"` + strings.Repeat("a", 256) + `"}`:          `"name" must have at most 255 character(s)`,
	} {
		if _, err := schema.Normalize(decode(given)); err == nil || !strings.Contains(err.Error(), wantErr) {
			t.Fatalf("%s: error = %v, want %q", given, err, wantErr)
		}
	}

	// A curated command builds the array from flags as []json.Number.
	for name, test := range map[string]struct {
		ids  []json.Number
		want string
	}{
		"IDs":       {[]json.Number{"7", "5", "5", "9223372036854775807"}, `{"userIds":[7,5,5,9223372036854775807]}`},
		"empty":     {[]json.Number{}, `{"userIds":[]}`},
		"nil slice": {nil, `{"userIds":[]}`},
	} {
		normalized, err := schema.Normalize(map[string]any{"userIds": test.ids})
		if err != nil || send(normalized) != test.want {
			t.Fatalf("%s: sent as %s (%v), want %s", name, send(normalized), err, test.want)
		}
	}
	for _, ids := range [][]json.Number{{"01"}, {"-1"}, {""}, {"1.5"}, {"9223372036854775808"}} {
		if _, err := schema.Normalize(map[string]any{"userIds": ids}); err == nil {
			t.Fatalf("%v unexpectedly accepted", ids)
		}
	}
}

func TestValidateResponseShape(t *testing.T) {
	tests := []struct {
		name    string
		kind    string
		value   any
		created bool
		signed  bool
		wantErr string
	}{
		{name: "paged", kind: "paged-object", value: map[string]any{"data": []any{}, "hasMore": false}},
		{name: "paged missing", kind: "paged-object", value: map[string]any{"data": []any{}}, wantErr: "hasMore"},
		{name: "paged empty more", kind: "paged-object", value: map[string]any{"data": []any{}, "hasMore": true}, wantErr: "empty page"},
		{name: "array", kind: "json-array", value: []any{}},
		{name: "array wrong root", kind: "json-array", value: map[string]any{}, wantErr: "array"},
		{name: "created id", kind: "json-object", value: map[string]any{"id": json.Number("9223372036854775807")}, created: true},
		{name: "created missing id", kind: "json-object", value: map[string]any{}, created: true, wantErr: "id"},
		{name: "signed link", kind: "json-object", value: map[string]any{"url": "https://example.test/file", "expiresInSeconds": json.Number("60")}, signed: true},
		{name: "insecure link", kind: "json-object", value: map[string]any{"url": "http://example.test/file"}, signed: true, wantErr: "HTTPS"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := ValidateResponseShape("fixture", test.kind, test.value, nil, test.created, test.signed)
			if test.wantErr == "" && err != nil {
				t.Fatalf("error = %v", err)
			}
			if test.wantErr != "" && (err == nil || !strings.Contains(err.Error(), test.wantErr)) {
				t.Fatalf("error = %v, want %q", err, test.wantErr)
			}
		})
	}
}

func TestClientDoConvertsOnlySafeJSONIntegers(t *testing.T) {
	const payload = `{"safe":9007199254740991,"positiveBoundary":9007199254740992,"negativeBoundary":-9007199254740992}`
	client := serverClient(t, http.StatusOK, payload, "")
	var out map[string]any
	if err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/boundaries"}, &out); err != nil {
		t.Fatal(err)
	}
	if out["safe"] != float64(9007199254740991) {
		t.Fatalf("safe = %#v", out["safe"])
	}
	for _, key := range []string{"positiveBoundary", "negativeBoundary"} {
		if _, ok := out[key].(string); !ok {
			t.Fatalf("%s = %#v, want exact string", key, out[key])
		}
	}
}

func TestDecodeRejectsTrailingJSON(t *testing.T) {
	client := serverClient(t, http.StatusOK, `{"ok":true} {"extra":true}`, "")
	var out any
	err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/trailing"}, &out)
	if err == nil || !strings.Contains(err.Error(), "trailing JSON") {
		t.Fatalf("error = %v", err)
	}
}

func TestClientDoAcceptsEmpty200And204(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusNoContent} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			client := serverClient(t, status, "", "")
			var out map[string]any
			if err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/empty"}, &out); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestClientDoReturnsStructuredAPIError(t *testing.T) {
	client := serverClient(t, http.StatusUnprocessableEntity, `{"message":"invalid"}`, "req-fixture")
	var out any
	err := client.Do(t.Context(), Request{Method: http.MethodPost, Path: "/invalid"}, &out)
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("error = %T %v", err, err)
	}
	if apiErr.Status != http.StatusUnprocessableEntity || apiErr.RequestID != "req-fixture" {
		t.Fatalf("APIError = %#v", apiErr)
	}
	if apiErr.Message != `{"message":"invalid"}` {
		t.Fatalf("message = %s", apiErr.Message)
	}
}

func TestJSONBodyWritesExactBytesAndContentType(t *testing.T) {
	var gotBody []byte
	var gotContentType string
	client := testClient(t, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		gotContentType = request.Header.Get("Content-Type")
		gotBody, _ = io.ReadAll(request.Body)
		return jsonResponse(http.StatusOK, `{}`), nil
	}))
	if err := client.Do(t.Context(), Request{
		Method:   http.MethodPost,
		Path:     "/json",
		JSONBody: map[string]any{"name": "fixture", "count": 2},
	}, new(any)); err != nil {
		t.Fatal(err)
	}
	if string(gotBody) != `{"count":2,"name":"fixture"}` {
		t.Fatalf("body = %s", gotBody)
	}
	if gotContentType != "application/json" {
		t.Fatalf("content type = %q", gotContentType)
	}
}

func TestMultipartStreamsPartMetadataAndBytes(t *testing.T) {
	payload := bytes.Repeat([]byte("streaming-fixture-"), 256*1024)
	reader := &chunkTrackingReader{reader: bytes.NewReader(payload)}
	var gotField, gotName, gotType string
	var gotBody []byte
	client := testClient(t, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		mediaType, params, err := mime.ParseMediaType(request.Header.Get("Content-Type"))
		if err != nil || mediaType != "multipart/form-data" {
			t.Fatalf("content type = %q, %v", request.Header.Get("Content-Type"), err)
		}
		part, err := multipart.NewReader(request.Body, params["boundary"]).NextPart()
		if err != nil {
			t.Fatal(err)
		}
		gotField, gotName, gotType = part.FormName(), part.FileName(), part.Header.Get("Content-Type")
		gotBody, err = io.ReadAll(part)
		if err != nil {
			t.Fatal(err)
		}
		return jsonResponse(http.StatusCreated, `{}`), nil
	}))
	err := client.Do(t.Context(), Request{
		Method: http.MethodPost,
		Path:   "/multipart",
		Multipart: &MultipartFileBody{
			FieldName:   "file",
			FileName:    "fixture.bin",
			ContentType: "application/x-fixture",
			Reader:      reader,
		},
	}, new(any))
	if err != nil {
		t.Fatal(err)
	}
	if gotField != "file" || gotName != "fixture.bin" || gotType != "application/x-fixture" {
		t.Fatalf("part = field %q name %q type %q", gotField, gotName, gotType)
	}
	if !bytes.Equal(gotBody, payload) {
		t.Fatalf("multipart bytes = %d, want %d", len(gotBody), len(payload))
	}
	if reader.maxRead >= len(payload) {
		t.Fatalf("upload was pre-buffered in one read: max=%d total=%d", reader.maxRead, len(payload))
	}
}

func TestJSONBodyAndMultipartAreMutuallyExclusive(t *testing.T) {
	called := false
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		called = true
		return jsonResponse(http.StatusOK, `{}`), nil
	}))
	err := client.Do(t.Context(), Request{
		Method:   http.MethodPost,
		Path:     "/ambiguous",
		JSONBody: map[string]any{"ok": true},
		Multipart: &MultipartFileBody{
			FieldName: "file",
			FileName:  "fixture",
			Reader:    strings.NewReader("fixture"),
		},
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "mutually exclusive") {
		t.Fatalf("error = %v", err)
	}
	if called {
		t.Fatal("ambiguous request reached transport")
	}
}

func TestMultipartCopyFailureReachesCaller(t *testing.T) {
	copyErr := errors.New("fixture copy failure")
	client := testClient(t, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		_, err := io.Copy(io.Discard, request.Body)
		if err != nil {
			return nil, err
		}
		return jsonResponse(http.StatusOK, `{}`), nil
	}))
	err := client.Do(t.Context(), Request{
		Method: http.MethodPost,
		Path:   "/copy-error",
		Multipart: &MultipartFileBody{
			FieldName: "file",
			FileName:  "fixture",
			Reader:    &failingReader{err: copyErr},
		},
	}, nil)
	if !errors.Is(err, copyErr) {
		t.Fatalf("error = %v", err)
	}
}

func TestMultipartContextCancellationTerminatesCopy(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	reader := &cancelReader{ctx: ctx, started: make(chan struct{})}
	client := testClient(t, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		_, err := io.Copy(io.Discard, request.Body)
		return nil, err
	}))
	done := make(chan error, 1)
	go func() {
		done <- client.Do(ctx, Request{
			Method: http.MethodPost,
			Path:   "/cancel",
			Multipart: &MultipartFileBody{
				FieldName: "file",
				FileName:  "fixture",
				Reader:    reader,
			},
		}, nil)
	}()
	<-reader.started
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("error = %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("multipart copy goroutine did not terminate")
	}
}

func TestJSONBodylessRequestHasNoContentType(t *testing.T) {
	client := testClient(t, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		if value := request.Header.Get("Content-Type"); value != "" {
			t.Fatalf("content type = %q", value)
		}
		if request.Body != nil {
			t.Fatal("bodyless request has a body")
		}
		return jsonResponse(http.StatusOK, ""), nil
	}))
	if err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/bodyless"}, nil); err != nil {
		t.Fatal(err)
	}
}

func TestNewRejectsInvalidOptionsBeforeNetworkAccess(t *testing.T) {
	tests := []struct {
		name string
		opts ClientOptions
	}{
		{name: "whitespace API key", opts: ClientOptions{APIKey: " \t\n"}},
		{name: "negative timeout", opts: ClientOptions{APIKey: "fixture", Timeout: -time.Second}},
		{name: "malformed URL", opts: ClientOptions{APIKey: "fixture", ServerURL: "https://[::1"}},
		{name: "relative URL", opts: ClientOptions{APIKey: "fixture", ServerURL: "/api"}},
		{name: "non-http URL", opts: ClientOptions{APIKey: "fixture", ServerURL: "ftp://example.test/api"}},
		{name: "URL without host", opts: ClientOptions{APIKey: "fixture", ServerURL: "https:///api"}},
		{name: "URL with query", opts: ClientOptions{APIKey: "fixture", ServerURL: "https://example.test/api?token=bad"}},
		{name: "URL with fragment", opts: ClientOptions{APIKey: "fixture", ServerURL: "https://example.test/api#fragment"}},
		{name: "remote plaintext URL", opts: ClientOptions{APIKey: "fixture", ServerURL: "http://example.test/api"}},
		{name: "URL with credentials", opts: ClientOptions{APIKey: "fixture", ServerURL: "https://user:pass@example.test/api"}},
		{name: "oversized response limit", opts: ClientOptions{APIKey: "fixture", MaxResponseBytes: MaxResponseBytes + 1}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := New(test.opts); err == nil {
				t.Fatal("New() succeeded")
			}
		})
	}
}

func TestNewPreservesAPIKeyAndCustomHTTPClient(t *testing.T) {
	custom := &http.Client{Timeout: 91 * time.Second}
	client, err := New(ClientOptions{
		APIKey:     "  exact-key  ",
		ServerURL:  "https://example.test/base/",
		Timeout:    7 * time.Second,
		HTTPClient: custom,
	})
	if err != nil {
		t.Fatal(err)
	}
	if client.APIKey() != "  exact-key  " {
		t.Fatalf("API key = %q", client.APIKey())
	}
	if client.http == custom || client.http.Timeout != 91*time.Second || client.http.CheckRedirect == nil {
		t.Fatal("custom HTTP client was not safely cloned")
	}
	if custom.CheckRedirect != nil {
		t.Fatal("caller-owned HTTP client was mutated")
	}
	if client.Timeout() != custom.Timeout {
		t.Fatalf("reported timeout = %s", client.Timeout())
	}
	if client.ServerURL() != "https://example.test/base" {
		t.Fatalf("server URL = %q", client.ServerURL())
	}
}

func TestNewAcceptsLiteralLoopbackHTTP(t *testing.T) {
	for _, serverURL := range []string{"http://localhost:1234", "http://127.0.0.42:1234", "http://[::1]:1234"} {
		if _, err := New(ClientOptions{APIKey: "fixture", ServerURL: serverURL}); err != nil {
			t.Fatalf("%s: %v", serverURL, err)
		}
	}
}

func TestClientNeverFollowsRedirectsOrForwardsAPIKey(t *testing.T) {
	destinationCalls := 0
	destination := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		destinationCalls++
	}))
	t.Cleanup(destination.Close)
	sourceCalls := 0
	source := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		sourceCalls++
		if request.Header.Get("X-API-Key") != "fixture" {
			t.Fatal("source did not receive API key")
		}
		http.Redirect(response, request, destination.URL, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(source.Close)
	client, err := New(ClientOptions{APIKey: "fixture", ServerURL: source.URL})
	if err != nil {
		t.Fatal(err)
	}
	err = client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/redirect"}, new(any))
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != http.StatusTemporaryRedirect {
		t.Fatalf("error = %T %v", err, err)
	}
	if sourceCalls != 1 || destinationCalls != 0 {
		t.Fatalf("source calls = %d, destination calls = %d", sourceCalls, destinationCalls)
	}
}

func TestClientBoundsSuccessAndErrorBodies(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusBadRequest} {
		client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
			response := jsonResponse(status, "12345")
			response.ContentLength = 5
			return response, nil
		}))
		client.opts.MaxResponseBytes = 4
		var out any
		err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/large"}, &out)
		var tooLarge *ResponseTooLargeError
		if !errors.As(err, &tooLarge) || tooLarge.Limit != 4 {
			t.Fatalf("status %d error = %T %v", status, err, err)
		}
	}
}

func TestDoJoinsConfiguredBasePath(t *testing.T) {
	var gotPath string
	client, err := New(ClientOptions{
		APIKey:    "fixture",
		ServerURL: "https://example.test/proxy/plaky/",
		HTTPClient: &http.Client{Transport: roundTripperFunc(func(request *http.Request) (*http.Response, error) {
			gotPath = request.URL.EscapedPath()
			return jsonResponse(http.StatusOK, `{}`), nil
		})},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.Do(t.Context(), Request{Method: http.MethodGet, Path: "/v1/public/items/a%2Fb"}, new(any)); err != nil {
		t.Fatal(err)
	}
	if gotPath != "/proxy/plaky/v1/public/items/a%2Fb" {
		t.Fatalf("request path = %q", gotPath)
	}
}

func TestDefaultServerURLRemainsUnchanged(t *testing.T) {
	client, err := New(ClientOptions{APIKey: "fixture"})
	if err != nil {
		t.Fatal(err)
	}
	if client.ServerURL() != DefaultServerURL {
		t.Fatalf("server URL = %q", client.ServerURL())
	}
}

func serverClient(t *testing.T, status int, body string, requestID string) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		if requestID != "" {
			response.Header().Set("X-Request-ID", requestID)
		}
		response.WriteHeader(status)
		_, _ = io.WriteString(response, body)
	}))
	t.Cleanup(server.Close)
	client, err := New(ClientOptions{APIKey: "fixture", ServerURL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func testClient(t *testing.T, transport http.RoundTripper) *Client {
	t.Helper()
	client, err := New(ClientOptions{
		APIKey:     "fixture",
		ServerURL:  "https://example.test",
		HTTPClient: &http.Client{Transport: transport},
	})
	if err != nil {
		t.Fatal(err)
	}
	return client
}

type roundTripperFunc func(*http.Request) (*http.Response, error)

func (function roundTripperFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return function(request)
}

type errorReadCloser struct {
	err error
}

func (reader *errorReadCloser) Read([]byte) (int, error) { return 0, reader.err }
func (reader *errorReadCloser) Close() error             { return nil }

func jsonResponse(status int, body string) *http.Response {
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

type chunkTrackingReader struct {
	reader  io.Reader
	maxRead int
}

func (reader *chunkTrackingReader) Read(buffer []byte) (int, error) {
	if len(buffer) > reader.maxRead {
		reader.maxRead = len(buffer)
	}
	return reader.reader.Read(buffer)
}

type failingReader struct {
	err error
}

func (reader *failingReader) Read([]byte) (int, error) { return 0, reader.err }

type cancelReader struct {
	ctx     context.Context
	started chan struct{}
	once    sync.Once
}

func (reader *cancelReader) Read([]byte) (int, error) {
	reader.once.Do(func() { close(reader.started) })
	<-reader.ctx.Done()
	return 0, reader.ctx.Err()
}

type trackedResponseBody struct {
	io.Reader
	closed bool
}

func (b *trackedResponseBody) Close() error { b.closed = true; return nil }

func TestGETRetriesCloseEachResponseAndRespectBudget(t *testing.T) {
	for _, status := range []int{408, 429, 500, 502, 503, 504, 400, 501, 505} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var bodies []*trackedResponseBody
			client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
				if len(bodies) > 0 && !bodies[len(bodies)-1].closed {
					t.Fatal("retry before closing response")
				}
				b := &trackedResponseBody{Reader: strings.NewReader("{}")}
				bodies = append(bodies, b)
				r := jsonResponse(status, "")
				r.Header.Set("Retry-After", "0")
				r.Body = b
				return r, nil
			}))
			var apiErr *APIError
			err := client.Do(t.Context(), Request{Method: "GET", Path: "/read"}, nil)
			if !errors.As(err, &apiErr) || apiErr.Status != status || apiErr.RetryAfterMs == nil || *apiErr.RetryAfterMs != 0 {
				t.Fatalf("error = %v", err)
			}
			want := 3
			if status == 400 || status == 501 || status == 505 {
				want = 1
			}
			if len(bodies) != want || !bodies[len(bodies)-1].closed {
				t.Fatalf("got %d calls, want %d closed responses", len(bodies), want)
			}
		})
	}
}

func TestGETRecoversFromTransientTransportError(t *testing.T) {
	calls := 0
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return nil, io.ErrUnexpectedEOF
		}
		return jsonResponse(200, `{"ok":true}`), nil
	}))
	var out map[string]any
	if err := client.Do(t.Context(), Request{Method: "GET", Path: "/read"}, &out); err != nil || out["ok"] != true || calls != 2 {
		t.Fatalf("out %v, calls %d, err %v", out, calls, err)
	}
}

func TestWritesAreSingleAttemptEvenWithIdempotency(t *testing.T) {
	for _, method := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		for _, transportFailure := range []bool{false, true} {
			calls := 0
			client := testClient(t, roundTripperFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Header.Get("Idempotency-Key") != "write-once" {
					t.Fatal("missing explicit idempotency key")
				}
				if transportFailure {
					return nil, io.ErrUnexpectedEOF
				}
				return jsonResponse(503, ""), nil
			}))
			req := Request{Method: method, Path: "/write", Idempotency: "write-once"}
			if err := client.Do(t.Context(), req, nil); err == nil || calls != 1 {
				t.Fatalf("%s made %d calls, err %v", method, calls, err)
			}
		}
	}
}

func TestRetryAfterDateClampAndCancellation(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for raw, want := range map[string]int64{"0": 0, "3": 3000, "61": 60000, now.Add(2 * time.Minute).Format(http.TimeFormat): 60000, now.Add(5 * time.Second).Format(http.TimeFormat): 5000, now.Add(-time.Hour).Format(http.TimeFormat): 0} {
		got := parseRetryAfter(raw, now)
		if got == nil || *got != want {
			t.Fatalf("Retry-After %s = %v", raw, got)
		}
	}
	for _, raw := range []string{"", "-1", "+1", "1.5", "1e2", "tomorrow", "99999999999999999999999"} {
		if parseRetryAfter(raw, now) != nil {
			t.Fatalf("accepted %q", raw)
		}
	}
	delay, ok := retryDelay(&APIError{Status: 429, RetryAfterMs: parseRetryAfter("99999999999999999999999", now)}, 0)
	if !ok || delay != 100*time.Millisecond {
		t.Fatalf("delay %v", delay)
	}
	calls := 0
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		calls++
		r := jsonResponse(429, "")
		r.Header.Set("Retry-After", "60")
		return r, nil
	}))
	if err := client.Do(ctx, Request{Method: "GET", Path: "/slow"}, nil); !errors.Is(err, context.DeadlineExceeded) || calls != 1 {
		t.Fatalf("err %v, calls %d", err, calls)
	}
}

func TestMalformedCreatedIDsAndSignedMetadataFailAtOperationBoundary(t *testing.T) {
	for _, value := range []string{`"01"`, `"9223372036854775808"`, "1e2", "1.0", "1.5", "-0", "-1", "true", "null", "{}"} {
		client := testClient(t, roundTripperFunc(func(r *http.Request) (*http.Response, error) {
			status := 200
			if r.Method == http.MethodPost {
				status = 201
			}
			return jsonResponse(status, `{"id":`+value+`,"expiresInSeconds":`+value+`,"url":"https://example.test/file"}`), nil
		}))
		if _, err := client.CreateItem(t.Context(), CreateItemOptions{SpaceId: "1", BoardId: "2", JSONBody: map[string]any{}}); err == nil {
			t.Errorf("accepted id %s", value)
		}
		if _, err := client.GetItemFileDownload(t.Context(), GetItemFileDownloadOptions{SpaceId: "1", BoardId: "2", ItemId: "3", ItemFileId: "4"}); err == nil {
			t.Errorf("accepted expiry %s", value)
		}
	}
	for _, link := range []string{"https://", "https:///file", "https://?private", "https://bad host/private", "https://:443/private", "https://example.test/%zz", "http://example.test/private"} {
		err := ValidateResponseShape("download", "json-object", map[string]any{"url": link}, nil, false, true)
		if err == nil || strings.Contains(err.Error(), link) {
			t.Fatal("accepted or exposed invalid download URL")
		}
	}
}

// A success that arrives before the file was read to its end is no success: the
// API may have stored part of it.
func TestMultipartEarlySuccessIsNotACompletedUpload(t *testing.T) {
	for name, readAll := range map[string]bool{"before the body": false, "after the body": true} {
		client := testClient(t, roundTripperFunc(func(r *http.Request) (*http.Response, error) {
			if readAll {
				_, _ = io.Copy(io.Discard, r.Body)
			} else {
				_, _ = io.ReadFull(r.Body, make([]byte, 64))
			}
			return &http.Response{StatusCode: 201, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"id":5}`))}, nil
		}))
		var out any
		err := client.Do(t.Context(), Request{Method: "POST", Path: "/upload", Multipart: &MultipartFileBody{FileName: "test", Reader: strings.NewReader(strings.Repeat("x", 1<<20))}}, &out)
		if readAll && err != nil || !readAll && (!errors.Is(err, io.ErrUnexpectedEOF) || out != nil) {
			t.Fatalf("%s: out %v, error %v", name, out, err)
		}
	}
}

func TestOptionalArraysMayBeNullOrAbsent(t *testing.T) {
	for text, valid := range map[string]bool{`{}`: true, `{"a":null}`: true, `{"a":[]}`: true, `{"a":[null]}`: true, `{"a":{}}`: false, `{"a":""}`: false, `{"a":0}`: false, `{"a":false}`: false} {
		var value any
		if err := json.Unmarshal([]byte(text), &value); err != nil {
			t.Fatal(err)
		}
		err := ValidateOptionalArrays("op", value, "a")
		if (err == nil) != valid || err != nil && !IsRequestFailure(err) {
			t.Fatalf("%s: %v", text, err)
		}
	}
}

func TestMultipartEarlyRejectionClosesResponse(t *testing.T) {
	b := &trackedResponseBody{Reader: strings.NewReader("rejected")}
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 413, Header: make(http.Header), Body: b}, nil
	}))
	var apiErr *APIError
	err := client.Do(t.Context(), Request{Method: "POST", Path: "/upload", Multipart: &MultipartFileBody{FileName: "test", Reader: strings.NewReader("upload")}}, nil)
	if !errors.As(err, &apiErr) || apiErr.Status != 413 || !b.closed {
		t.Fatalf("closed %v, err %v", b.closed, err)
	}
}

func TestMultipartCancellationInterruptsBlockedSourceRead(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	source, producer := io.Pipe()
	defer producer.Close()
	started := make(chan struct{})
	client := testClient(t, roundTripperFunc(func(r *http.Request) (*http.Response, error) {
		close(started)
		_, err := io.Copy(io.Discard, r.Body)
		return nil, err
	}))
	result := make(chan error, 1)
	go func() {
		result <- client.Do(ctx, Request{Method: "POST", Path: "/upload", Multipart: &MultipartFileBody{FileName: "source", Reader: source}}, nil)
	}()
	<-started
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("err = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("canceled upload still reading source")
	}
}

func TestGETDoesNotRetryMalformedJSON(t *testing.T) {
	calls := 0
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) { calls++; return jsonResponse(200, `{"id":`), nil }))
	var out any
	if err := client.Do(t.Context(), Request{Method: "GET", Path: "/read"}, &out); err == nil || calls != 1 {
		t.Fatalf("calls %d, err %v", calls, err)
	}
}

func TestWriteTransportUsesFreshHTTP1Connections(t *testing.T) {
	transport := &http.Transport{ForceAttemptHTTP2: true, TLSClientConfig: &tls.Config{NextProtos: []string{"h2", "http/1.1"}}}
	c, err := New(ClientOptions{APIKey: "fixture", HTTPClient: &http.Client{Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	write := c.writeHTTP.Transport.(*http.Transport)
	if !write.DisableKeepAlives || write.Protocols.HTTP2() || !slices.Equal(write.TLSClientConfig.NextProtos, []string{"http/1.1"}) {
		t.Fatal("write transport allows pooled or HTTP/2 retries")
	}
	if c.http.Transport != transport || !slices.Contains(transport.TLSClientConfig.NextProtos, "h2") || transport.DisableKeepAlives {
		t.Fatal("write policy mutated the read transport")
	}
}

func TestUndocumentedSuccessStatuses(t *testing.T) {
	for _, method := range []string{"GET", "PATCH"} {
		calls := 0
		client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
			calls++
			r := jsonResponse(202, "unreadable")
			r.Header.Set("X-Request-ID", "req-202")
			return r, nil
		}))
		var out any
		err := client.Do(t.Context(), Request{Method: method, Path: "/op", ExpectedStatuses: []int{200, 201}}, &out)
		var unexpected *UnexpectedStatusError
		if err == nil || calls != 1 || out != nil {
			t.Fatalf("%s: calls %d, result %v, err %v", method, calls, out, err)
		}
		if method == "PATCH" {
			if !errors.As(err, &unexpected) || unexpected.Status != 202 || unexpected.RequestID != "req-202" {
				t.Fatalf("write error %v", err)
			}
		} else if errors.As(err, &unexpected) || !strings.Contains(err.Error(), "decode response") {
			t.Fatalf("read error %v", err)
		}
	}
}

func TestUnreadableErrorBodyPreservesHTTPStatus(t *testing.T) {
	calls := 0
	client := testClient(t, roundTripperFunc(func(*http.Request) (*http.Response, error) {
		calls++
		r := jsonResponse(501, "")
		r.Body = &errorReadCloser{err: io.ErrUnexpectedEOF}
		return r, nil
	}))
	var apiErr *APIError
	err := client.Do(t.Context(), Request{Method: "GET", Path: "/read"}, nil)
	if calls != 1 || !errors.As(err, &apiErr) || apiErr.Status != 501 || !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("calls %d, error %v", calls, err)
	}
}
