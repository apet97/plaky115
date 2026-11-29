package plakysdk

import (
	"fmt"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Text that is not valid UTF-8 cannot be sent as written: encoding/json
// replaces each bad byte with U+FFFD, and net/url percent-encodes the raw
// bytes. Every request part is therefore checked before any request, and the
// refusal names the part and never the value.

// JoinJSONPointer appends one reference token to a JSON pointer.
func JoinJSONPointer(pointer, token string) string {
	token = strings.ReplaceAll(token, "~", "~0")
	token = strings.ReplaceAll(token, "/", "~1")
	return pointer + "/" + token
}

// IsPrintableASCII reports whether every byte of value is in U+0020 to U+007E,
// the characters an HTTP header value and a multipart part header carry the
// same way from every client.
func IsPrintableASCII(value string) bool {
	for index := 0; index < len(value); index++ {
		if value[index] < 0x20 || value[index] > 0x7e {
			return false
		}
	}
	return true
}

// bodyTextProblem refuses a request body that holds a string or a property
// name that is not valid UTF-8, at any depth.
func bodyTextProblem(body any) error {
	if what, pointer := malformedText(reflect.ValueOf(body), "$"); what != "" {
		return fmt.Errorf("JSON body %s at %s is not valid UTF-8", what, pointer)
	}
	return nil
}

// malformedText walks a value as encoding/json would and returns what it found
// ("string" or "property name") and the JSON pointer to it. A bad property
// name is reported at its object, so the name itself is never printed.
func malformedText(value reflect.Value, pointer string) (string, string) {
	switch value.Kind() {
	case reflect.String:
		if !utf8.ValidString(value.String()) {
			return "string", pointer
		}
	case reflect.Interface, reflect.Pointer:
		if !value.IsNil() {
			return malformedText(value.Elem(), pointer)
		}
	case reflect.Slice, reflect.Array:
		if value.Type().Elem().Kind() == reflect.Uint8 {
			return "", "" // encoding/json sends bytes as base64
		}
		for index := 0; index < value.Len(); index++ {
			if what, where := malformedText(value.Index(index), JoinJSONPointer(pointer, strconv.Itoa(index))); what != "" {
				return what, where
			}
		}
	case reflect.Map:
		keys := value.MapKeys()
		if value.Type().Key().Kind() == reflect.String {
			slices.SortFunc(keys, func(a, b reflect.Value) int { return strings.Compare(a.String(), b.String()) })
		}
		for _, key := range keys {
			if key.Kind() == reflect.String && !utf8.ValidString(key.String()) {
				return "property name", pointer
			}
		}
		for _, key := range keys {
			if what, where := malformedText(value.MapIndex(key), JoinJSONPointer(pointer, fmt.Sprint(key.Interface()))); what != "" {
				return what, where
			}
		}
	case reflect.Struct:
		for index := 0; index < value.NumField(); index++ {
			field := value.Type().Field(index)
			if !field.IsExported() {
				continue
			}
			if what, where := malformedText(value.Field(index), JoinJSONPointer(pointer, field.Name)); what != "" {
				return what, where
			}
		}
	}
	return "", ""
}

// textProblem is the last check before a request is built. Commands refuse
// malformed text earlier and with the flag's name; this covers every caller of
// Do, so nothing reaches the wire without it.
func (req Request) textProblem() error {
	if path, err := url.PathUnescape(req.Path); err == nil && !utf8.ValidString(path) {
		return fmt.Errorf("request path is not valid UTF-8")
	}
	names := make([]string, 0, len(req.Query))
	for name := range req.Query {
		if !utf8.ValidString(name) {
			return fmt.Errorf("a query parameter name is not valid UTF-8")
		}
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		for _, value := range req.Query[name] {
			if !utf8.ValidString(value) {
				return fmt.Errorf("query parameter %q is not valid UTF-8", name)
			}
		}
	}
	if !IsPrintableASCII(req.Idempotency) {
		return fmt.Errorf("idempotency key must use printable ASCII only")
	}
	if m := req.Multipart; m != nil {
		if !utf8.ValidString(m.FileName) {
			return fmt.Errorf("multipart file name is not valid UTF-8")
		}
		if !IsPrintableASCII(m.ContentType) || !IsPrintableASCII(m.FieldName) {
			return fmt.Errorf("multipart content type and field name must use printable ASCII only")
		}
	}
	return bodyTextProblem(req.JSONBody)
}

// hasHeaderControl reports a header value the net/http transport refuses to
// send: one with a control character other than a tab.
func hasHeaderControl(value string) bool {
	for index := 0; index < len(value); index++ {
		if (value[index] < 0x20 && value[index] != '\t') || value[index] == 0x7f {
			return true
		}
	}
	return false
}
