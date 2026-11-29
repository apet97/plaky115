package plakysdk

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"strconv"
	"unicode/utf8"
)

// MaxSafeInteger is the largest integer a JSON client that reads numbers as
// doubles can state exactly.
const MaxSafeInteger = 1<<53 - 1

// BodyKind is the constraint one JSON request-body property carries.
type BodyKind int

const (
	// BodyAny constrains presence only.
	BodyAny BodyKind = iota
	// BodyString is a JSON string. Its length is counted in Unicode code
	// points, as the raw MCP schema counts it.
	BodyString
	// BodyID is a non-negative int64 ID, sent as a JSON number.
	BodyID
)

// BodyField is one constrained property of a JSON request body. A zero
// MaxLength means no upper bound.
type BodyField struct {
	Name      string
	Required  bool
	Kind      BodyKind
	MinLength int
	MaxLength int
}

// BodySchema states what the operation metadata requires of a JSON request
// body. The generated raw MCP schema enforces the same constraints.
type BodySchema struct {
	Required bool
	Fields   []BodyField
}

// Normalize checks body against the schema and returns the body to send. An
// ID given as a canonical digit string or as an integer spelled with a
// fraction or exponent is replaced by its decimal JSON number; an integer
// literal is kept byte for byte. The caller's map is never modified.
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

// bodyID accepts what the raw MCP int64 ID schema accepts: a canonical digit
// string, or a JSON number a double-reading client sees as a non-negative safe
// integer. It also accepts an integer literal above that range, which only a
// reader of the JSON text can hold exactly.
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
