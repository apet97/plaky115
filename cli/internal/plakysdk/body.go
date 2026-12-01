package plakysdk

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

const MaxSafeInteger = 1<<53 - 1

type BodyKind int

const (
	BodyAny BodyKind = iota
	BodyString
	BodyID
	BodyIDArray
)

type BodyField struct {
	Name      string
	Required  bool
	Kind      BodyKind
	MinLength int
	MaxLength int
	FileName  bool
}

const MaxFileNameBytes = 255

func FileNameProblem(name string) string {
	switch {
	case name == "":
		return "must be non-empty"
	case name == "." || name == "..":
		return "must not be a dot segment"
	case strings.ContainsAny(name, `/\`) || !utf8.ValidString(name) || len(name) > MaxFileNameBytes:
		return fmt.Sprintf("must be a safe UTF-8 name of at most %d bytes", MaxFileNameBytes)
	}
	for _, r := range name {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) {
			return "must not contain control characters"
		}
	}
	return ""
}

type BodySchema struct {
	Required bool
	Fields   []BodyField
}

func (s BodySchema) Normalize(body any) (any, error) {
	if body == nil {
		if s.Required {
			return nil, fmt.Errorf("JSON body is required")
		}
		return nil, nil
	}
	record, ok := body.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("JSON body must be a JSON object")
	}
	if err := bodyTextProblem(record); err != nil {
		return nil, err
	}
	out, cloned := record, false
	for _, field := range s.Fields {
		value, present := record[field.Name]
		if !present {
			if field.Required {
				return nil, fmt.Errorf("JSON body property %q is required", field.Name)
			}
			continue
		}
		switch field.Kind {
		case BodyString:
			text, ok := value.(string)
			if !ok {
				return nil, fmt.Errorf("JSON body property %q must be a string", field.Name)
			}
			length := utf8.RuneCountInString(text)
			if length < field.MinLength {
				return nil, fmt.Errorf("JSON body property %q must have at least %d character(s)", field.Name, field.MinLength)
			}
			if field.MaxLength > 0 && length > field.MaxLength {
				return nil, fmt.Errorf("JSON body property %q must have at most %d character(s)", field.Name, field.MaxLength)
			}
			if problem := FileNameProblem(text); field.FileName && problem != "" {
				return nil, fmt.Errorf("JSON body property %q %s", field.Name, problem)
			}
		case BodyIDArray:
			ids, ok := bodyIDArray(value)
			if !ok {
				return nil, fmt.Errorf("JSON body property %q must be an array of non-negative int64 IDs", field.Name)
			}
			if !cloned {
				out, cloned = maps.Clone(record), true
			}
			out[field.Name] = ids
		case BodyID:
			id, ok := bodyID(value)
			if !ok {
				return nil, fmt.Errorf("JSON body property %q must be a non-negative int64 ID", field.Name)
			}
			if id != value {
				if !cloned {
					out, cloned = maps.Clone(record), true
				}
				out[field.Name] = id
			}
		}
	}
	return out, nil
}

func bodyIDArray(value any) ([]json.Number, bool) {
	var elements []any
	switch typed := value.(type) {
	case []any:
		elements = typed
	case []json.Number:
		elements = make([]any, len(typed))
		for index, id := range typed {
			elements[index] = id.String()
		}
	default:
		return nil, false
	}
	ids := make([]json.Number, len(elements))
	for index, element := range elements {
		id, ok := bodyID(element)
		if !ok {
			return nil, false
		}
		ids[index] = id
	}
	return ids, true
}

func bodyID(value any) (json.Number, bool) {
	switch typed := value.(type) {
	case string:
		_, err := CanonicalInt64ID(typed)
		return json.Number(typed), err == nil
	case json.Number:
		text := typed.String()
		if _, err := CanonicalInt64ID(text); err == nil {
			return typed, true
		}
		number, err := strconv.ParseFloat(text, 64)
		if err != nil || number < 0 || number > MaxSafeInteger || number != math.Trunc(number) {
			return "", false
		}
		return json.Number(strconv.FormatInt(int64(number), 10)), true
	}
	return "", false
}
