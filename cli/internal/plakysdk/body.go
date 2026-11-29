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
	// BodyIDArray is an array whose every element is a BodyID. It is sent
	// with each element as a JSON number, in the caller's order, duplicates
	// included.
	BodyIDArray
)

// BodyField is one constrained property of a JSON request body. A zero
// MaxLength means no upper bound. FileName applies to a BodyString: the value
// names a stored file and follows the upload file-name rule.
type BodyField struct {
	Name      string
	Required  bool
	Kind      BodyKind
	MinLength int
	MaxLength int
	FileName  bool
}

// MaxFileNameBytes is the longest file name the toolkit sends, in UTF-8 bytes:
// request.filenamePolicy.maxUtf8Bytes of uploadItemFile in the operation
// metadata.
const MaxFileNameBytes = 255

// FileNameProblem says what is wrong with the name of a stored file, or returns
// "" for a name the rule accepts. A name is what a client later saves a
// download under: it is not empty and not a dot segment, has no slash,
// backslash or control character, and is at most MaxFileNameBytes of valid
// UTF-8. An upload and a rename share the rule.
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

// BodySchema states what the operation metadata requires of a JSON request
// body. The generated raw MCP schema enforces the same constraints.
type BodySchema struct {
	Required bool
	Fields   []BodyField
}

// Normalize checks body against the schema and returns the body to send. An
// ID given as a canonical digit string or as an integer spelled with a
// fraction or exponent is replaced by its decimal JSON number; an integer
// literal is kept byte for byte. The caller's map is never modified, and
// normalizing the result again changes nothing.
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

// bodyIDArray accepts a JSON array whose every element bodyID accepts. It also
// accepts the []json.Number a curated command builds from flags, or an earlier
// pass returned: each of those is text, so it follows the digit-string rule.
// The result is never nil: an empty array is sent as [], not as null.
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
