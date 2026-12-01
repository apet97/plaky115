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

func JoinJSONPointer(pointer, token string) string {
	token = strings.ReplaceAll(token, "~", "~0")
	token = strings.ReplaceAll(token, "/", "~1")
	return pointer + "/" + token
}

func IsPrintableASCII(value string) bool {
	for index := 0; index < len(value); index++ {
		if value[index] < 0x20 || value[index] > 0x7e {
			return false
		}
	}
	return true
}

func bodyTextProblem(body any) error {
	if what, pointer := malformedText(reflect.ValueOf(body), "$"); what != "" {
		return fmt.Errorf("JSON body %s at %s is not valid UTF-8", what, pointer)
	}
	return nil
}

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
			return "", ""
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

func hasHeaderControl(value string) bool {
	for index := 0; index < len(value); index++ {
		if (value[index] < 0x20 && value[index] != '\t') || value[index] == 0x7f {
			return true
		}
	}
	return false
}
