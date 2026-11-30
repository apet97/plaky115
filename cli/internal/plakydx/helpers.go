package plakydx

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

type openedUpload struct {
	Reader      io.Reader
	FileName    string
	ContentType string
	close       func() error
}

const (
	MaxUploadBytes         int64 = 25 * 1024 * 1024
	MaxUploadFilenameBytes       = plakysdk.MaxFileNameBytes
	MaxJSONBytes                 = 16 * 1024 * 1024
	MaxJSONDepth                 = 128
)

// EmptyValueAllowed is the annotation of a string flag whose empty value is a
// value of its own. The root command refuses an empty value given to any other
// string flag. The generator sets it where a parameter's schema admits "".
const EmptyValueAllowed = "plaky115.empty-value-allowed"

func (upload *openedUpload) Close() error {
	if upload.close == nil {
		return nil
	}
	return upload.close()
}

func requiredStringFlag(cmd *cobra.Command, name string) (string, error) {
	value, err := cmd.Flags().GetString(name)
	if err != nil {
		return "", err
	}
	if value == "" {
		return "", fmt.Errorf("--%s is required", name)
	}
	return value, nil
}

func requiredInt64IDFlag(cmd *cobra.Command, name string) (string, error) {
	value, err := requiredStringFlag(cmd, name)
	if err != nil {
		return "", err
	}
	if _, err := plakysdk.CanonicalInt64ID(value); err != nil {
		return "", fmt.Errorf("--%s: %w", name, err)
	}
	return value, nil
}

// decimalValue is a flag value that accepts only a canonical decimal integer:
// "0", or an optional minus sign and digits with no leading zero. pflag's own
// integer flags also accept base prefixes, underscores and a plus sign. The
// type name is "int" or "int64", so GetInt, GetInt64 and the help text behave
// as they do for pflag's integer flags.
type decimalValue struct {
	text     string
	typeName string
}

func (v *decimalValue) String() string { return v.text }
func (v *decimalValue) Type() string   { return v.typeName }

func (v *decimalValue) Set(text string) error {
	parsed, err := strconv.ParseInt(text, 10, 64)
	canonical := err == nil && strconv.FormatInt(parsed, 10) == text
	if v.typeName == "int64" {
		canonical = canonical && parsed >= 0
	} else {
		canonical = canonical && parsed >= -plakysdk.MaxSafeInteger && parsed <= plakysdk.MaxSafeInteger
	}
	if !canonical {
		return fmt.Errorf("must be a canonical decimal integer")
	}
	v.text = text
	return nil
}

// DecimalInt returns the value of an integer flag that accepts only a canonical
// decimal integer within the range a JSON number states exactly.
func DecimalInt() *decimalValue { return &decimalValue{text: "0", typeName: "int"} }

// DecimalInt64 returns the value of an integer flag that accepts only a
// canonical non-negative decimal int64.
func DecimalInt64() *decimalValue { return &decimalValue{text: "0", typeName: "int64"} }

// DecimalIntDefault is DecimalInt with a default the help text states.
func DecimalIntDefault(value int) *decimalValue {
	return &decimalValue{text: strconv.Itoa(value), typeName: "int"}
}

// DecimalInt64Default is DecimalInt64 with a default the help text states.
func DecimalInt64Default(value int64) *decimalValue {
	return &decimalValue{text: strconv.FormatInt(value, 10), typeName: "int64"}
}

func optionalStringFlag(cmd *cobra.Command, name string) (string, error) {
	return cmd.Flags().GetString(name)
}

func optionalStringArrayFlag(cmd *cobra.Command, name string) ([]string, error) {
	return cmd.Flags().GetStringArray(name)
}

func optionalIntFlag(cmd *cobra.Command, name string, bounds ...int) (int, error) {
	if len(bounds) > 2 {
		return 0, fmt.Errorf("--%s has invalid bounds", name)
	}
	value, err := cmd.Flags().GetInt(name)
	if err != nil {
		return 0, err
	}
	if len(bounds) >= 1 && (cmd.Flags().Changed(name) || value != 0) && value < bounds[0] {
		return 0, fmt.Errorf("--%s must be at least %d", name, bounds[0])
	}
	if len(bounds) == 2 && value > bounds[1] {
		return 0, fmt.Errorf("--%s must be at most %d", name, bounds[1])
	}
	return value, nil
}

// optionalStringPointerFlag and optionalIntPointerFlag read a flag whose schema
// admits "" or 0. They return nil unless the flag was given, so the zero value
// the caller gave is sent and not read back as "not given".
func optionalStringPointerFlag(cmd *cobra.Command, name string) (*string, error) {
	if !cmd.Flags().Changed(name) {
		return nil, nil
	}
	value, err := cmd.Flags().GetString(name)
	return &value, err
}

func optionalIntPointerFlag(cmd *cobra.Command, name string, bounds ...int) (*int, error) {
	if !cmd.Flags().Changed(name) {
		return nil, nil
	}
	value, err := optionalIntFlag(cmd, name, bounds...)
	return &value, err
}

func optionalInt64Flag(cmd *cobra.Command, name string) (*int64, error) {
	if !cmd.Flags().Changed(name) {
		return nil, nil
	}
	value, err := cmd.Flags().GetInt64(name)
	if err == nil && value < 0 {
		return nil, fmt.Errorf("--%s must be non-negative", name)
	}
	return &value, err
}

func optionalFloat64Flag(cmd *cobra.Command, name string) (*float64, error) {
	if !cmd.Flags().Changed(name) {
		return nil, nil
	}
	value, err := cmd.Flags().GetFloat64(name)
	return &value, err
}

func optionalBoolFlag(cmd *cobra.Command, name string) (*bool, error) {
	if !cmd.Flags().Changed(name) {
		return nil, nil
	}
	value, err := cmd.Flags().GetBool(name)
	return &value, err
}

func jsonBodyFlag(cmd *cobra.Command, schema plakysdk.BodySchema) (any, error) {
	raw, err := optionalStringFlag(cmd, "body")
	if err != nil {
		return nil, err
	}
	if raw == "" {
		if schema.Required {
			return nil, fmt.Errorf("--body is required")
		}
		return nil, nil
	}
	return ParseJSONBody(cmd, raw, schema)
}

func ParseBody(cmd *cobra.Command, raw string) (any, error) {
	var (
		body   []byte
		source = "--body"
	)
	if raw == "@-" {
		var err error
		body, err = ReadBoundedStdin(cmd, MaxJSONBytes, "read --body @-")
		if err != nil {
			return nil, err
		}
		source = "--body @-"
	} else if file, ok := strings.CutPrefix(raw, "@"); ok {
		handle, err := os.Open(file)
		if err != nil {
			return nil, fmt.Errorf("read --body file: %w", err)
		}
		defer handle.Close()
		body, err = readBounded(handle, MaxJSONBytes, "read --body file")
		if err != nil {
			return nil, err
		}
		source = "--body @" + file
	} else {
		if len([]byte(raw)) > MaxJSONBytes {
			return nil, fmt.Errorf("--body exceeds the %d-byte limit", MaxJSONBytes)
		}
		body = []byte(raw)
	}
	return decodeStrictJSON(body, source)
}

// ParseJSONBody reads a --body value (inline JSON, @file or @-) and returns it
// as the operation's schema normalizes it.
func ParseJSONBody(cmd *cobra.Command, raw string, schema plakysdk.BodySchema) (any, error) {
	value, err := ParseBody(cmd, raw)
	if err != nil {
		return nil, err
	}
	if value == nil && schema.Required {
		return nil, fmt.Errorf("JSON body must be a JSON object")
	}
	return schema.Normalize(value)
}

func ReadBoundedStdin(cmd *cobra.Command, limit int, source string) ([]byte, error) {
	input := cmd.InOrStdin()
	ctx := cmd.Context()
	if ctx == nil || ctx.Done() == nil {
		return readBounded(input, limit, source)
	}
	var interrupt func() error
	var clearDeadline func()
	var closeOnCancel func(error) error
	switch reader := input.(type) {
	case interface{ SetReadDeadline(time.Time) error }:
		interrupt = func() error { return reader.SetReadDeadline(time.Now()) }
		clearDeadline = func() { _ = reader.SetReadDeadline(time.Time{}) }
	case interface{ CloseWithError(error) error }:
		closeOnCancel = reader.CloseWithError
		interrupt = func() error { return reader.CloseWithError(ctx.Err()) }
	}
	if err := ctx.Err(); err != nil {
		if closeOnCancel != nil {
			_ = closeOnCancel(err)
		}
		return nil, err
	}
	type readResult struct {
		data []byte
		err  error
	}
	done := make(chan readResult, 1)
	go func() {
		data, err := readBoundedContext(ctx, input, limit, source)
		done <- readResult{data, err}
	}()
	select {
	case res := <-done:
		if canceled := ctx.Err(); canceled != nil {
			if closeOnCancel != nil {
				_ = closeOnCancel(canceled)
			}
			return nil, canceled
		}
		return res.data, res.err
	case <-ctx.Done():
		if interrupt != nil && interrupt() == nil {
			<-done
			if clearDeadline != nil {
				clearDeadline()
			}
		}
		return nil, ctx.Err()
	}
}

func readBoundedContext(ctx context.Context, input io.Reader, max int, source string) ([]byte, error) {
	var buf bytes.Buffer
	chunk := make([]byte, 4096)
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		remaining := max + 1 - buf.Len()
		if remaining <= 0 {
			return nil, fmt.Errorf("%s exceeds the %d-byte limit", source, max)
		}
		target := chunk
		if remaining < len(target) {
			target = target[:remaining]
		}
		n, err := input.Read(target)
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		if n > 0 {
			buf.Write(target[:n])
			if buf.Len() > max {
				return nil, fmt.Errorf("%s exceeds the %d-byte limit", source, max)
			}
		}
		if err == io.EOF {
			return buf.Bytes(), nil
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", source, err)
		}
	}
}

func readBounded(input io.Reader, max int, source string) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(input, int64(max)+1))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", source, err)
	}
	if len(body) > max {
		return nil, fmt.Errorf("%s exceeds the %d-byte limit", source, max)
	}
	return body, nil
}

func decodeStrictJSON(body []byte, source string) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	strict := strictJSON{decoder: decoder, body: body, source: source}
	value, err := strict.value("$", 0)
	if err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); err != io.EOF {
		if err == nil {
			return nil, strictJSONError(source, "$", "multiple JSON values")
		}
		return nil, strictJSONError(source, "$", err)
	}
	return value, nil
}

// strictJSON reads one JSON document token by token. It keeps the raw text
// beside the decoder because encoding/json repairs a string that is not
// well-formed Unicode: the decoded value no longer shows what was written.
type strictJSON struct {
	decoder *json.Decoder
	body    []byte
	source  string
}

// token returns the next token. For a string it also checks the literal as
// written; what names it in the refusal ("string" or "property name").
func (s strictJSON) token(pointer, what string) (json.Token, error) {
	start := s.decoder.InputOffset()
	token, err := s.decoder.Token()
	if err != nil {
		return nil, strictJSONError(s.source, pointer, err)
	}
	if _, isString := token.(string); isString {
		// Only white space, a comma or a colon can precede the literal.
		literal := s.body[start:s.decoder.InputOffset()]
		if problem := jsonStringProblem(literal[bytes.IndexByte(literal, '"'):]); problem != "" {
			return nil, fmt.Errorf("invalid --body JSON in %s: %s at %s %s", s.source, what, pointer, problem)
		}
	}
	// JSON text can spell a number no double holds, such as 1e400. The digits
	// would be sent as written, and Plaky was observed to store one and then
	// fail every read of that item (2026-11-29). A finite number keeps its text.
	if number, isNumber := token.(json.Number); isNumber {
		if value, _ := strconv.ParseFloat(string(number), 64); math.IsInf(value, 0) {
			return nil, fmt.Errorf("invalid --body JSON in %s: number at %s is outside the range of a double", s.source, pointer)
		}
	}
	return token, nil
}

// jsonStringProblem says why a JSON string literal the decoder accepted is not
// well-formed Unicode, or returns "". The decoder replaces each invalid byte,
// and each \uD800 to \uDFFF escape outside a high-then-low pair, with U+FFFD.
// The literal is read escape by escape, so a backslash that is itself escaped
// does not start one.
func jsonStringProblem(literal []byte) string {
	if !utf8.Valid(literal) {
		return "is not valid UTF-8"
	}
	surrogate := func(at int) (high, low bool) {
		if at+6 > len(literal) || literal[at] != '\\' || literal[at+1] != 'u' {
			return false, false
		}
		unit, err := strconv.ParseUint(string(literal[at+2:at+6]), 16, 16)
		return err == nil && unit >= 0xd800 && unit <= 0xdbff, err == nil && unit >= 0xdc00 && unit <= 0xdfff
	}
	for at := 1; at < len(literal)-1; at++ {
		if literal[at] != '\\' {
			continue
		}
		high, low := surrogate(at)
		switch {
		case high:
			if _, paired := surrogate(at + 6); !paired {
				return "has an unpaired surrogate escape"
			}
			at += 11
		case low:
			return "has an unpaired surrogate escape"
		default:
			at++ // the escaped character, which may be a backslash
		}
	}
	return ""
}

func (s strictJSON) value(pointer string, depth int) (any, error) {
	token, err := s.token(pointer, "string")
	if err != nil {
		return nil, err
	}
	delim, isDelim := token.(json.Delim)
	if !isDelim {
		return token, nil
	}
	if depth >= MaxJSONDepth {
		return nil, strictJSONError(s.source, pointer, fmt.Sprintf("maximum nesting depth %d exceeded", MaxJSONDepth))
	}

	switch delim {
	case '{':
		object := make(map[string]any)
		for s.decoder.More() {
			// A property name that fails is reported at its object.
			keyToken, err := s.token(pointer, "property name")
			if err != nil {
				return nil, err
			}
			key, ok := keyToken.(string)
			if !ok {
				return nil, strictJSONError(s.source, pointer, "object key must be a string")
			}
			childPointer := plakysdk.JoinJSONPointer(pointer, key)
			if _, exists := object[key]; exists {
				return nil, strictJSONError(s.source, childPointer, "duplicate object key")
			}
			value, err := s.value(childPointer, depth+1)
			if err != nil {
				return nil, err
			}
			object[key] = value
		}
		if err := s.delimiter('}', pointer); err != nil {
			return nil, err
		}
		return object, nil
	case '[':
		array := make([]any, 0)
		for s.decoder.More() {
			value, err := s.value(plakysdk.JoinJSONPointer(pointer, strconv.Itoa(len(array))), depth+1)
			if err != nil {
				return nil, err
			}
			array = append(array, value)
		}
		if err := s.delimiter(']', pointer); err != nil {
			return nil, err
		}
		return array, nil
	default:
		return nil, strictJSONError(s.source, pointer, "unexpected delimiter")
	}
}

func (s strictJSON) delimiter(want json.Delim, pointer string) error {
	token, err := s.decoder.Token()
	if err != nil {
		return strictJSONError(s.source, pointer, err)
	}
	if token != want {
		return strictJSONError(s.source, pointer, fmt.Sprintf("expected %q", want))
	}
	return nil
}

func strictJSONError(source, pointer string, detail any) error {
	return fmt.Errorf("invalid --body JSON in %s at %s: %v", source, pointer, detail)
}

func openUploadFlag(cmd *cobra.Command) (*openedUpload, error) {
	return OpenUpload(cmd)
}

func OpenUpload(cmd *cobra.Command) (*openedUpload, error) {
	source, err := requiredStringFlag(cmd, "file")
	if err != nil {
		return nil, err
	}
	fileName, err := optionalStringFlag(cmd, "filename")
	if err != nil {
		return nil, err
	}
	contentType, err := optionalStringFlag(cmd, "content-type")
	if err != nil {
		return nil, err
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}

	if source == "-" {
		if fileName == "" {
			return nil, fmt.Errorf("--filename is required with --file -")
		}
		contentType, err = ValidateUploadMetadata(fileName, contentType)
		if err != nil {
			return nil, err
		}
		data, err := ReadBoundedStdin(cmd, int(MaxUploadBytes), "read --file -")
		if err != nil {
			return nil, err
		}
		return &openedUpload{Reader: bytes.NewReader(data), FileName: fileName, ContentType: contentType}, nil
	}

	if fileName == "" {
		fileName = filepath.Base(source)
	}
	contentType, err = ValidateUploadMetadata(fileName, contentType)
	if err != nil {
		return nil, err
	}
	// Opening a FIFO that has no writer blocks and cannot be cancelled, so
	// refuse anything but a regular file before opening it. The check on the
	// open descriptor below still covers a path replaced in between.
	if info, err := os.Stat(source); err == nil && !info.Mode().IsRegular() {
		return nil, fmt.Errorf("--file must name a regular file")
	}
	file, err := os.Open(source)
	if err != nil {
		return nil, fmt.Errorf("open --file: %w", err)
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, fmt.Errorf("stat --file: %w", err)
	}
	if !info.Mode().IsRegular() {
		file.Close()
		return nil, fmt.Errorf("--file must name a regular file")
	}
	if info.Size() > MaxUploadBytes {
		file.Close()
		return nil, fmt.Errorf("upload exceeds the %d-byte limit", MaxUploadBytes)
	}
	return &openedUpload{
		Reader:      &uploadReader{file: file, remaining: MaxUploadBytes},
		FileName:    fileName,
		ContentType: contentType,
		close:       file.Close,
	}, nil
}

func ValidateUploadMetadata(fileName, contentType string) (string, error) {
	// A rename body follows the same rule through BodySchema.
	if problem := plakysdk.FileNameProblem(fileName); problem != "" {
		return "", fmt.Errorf("upload filename %s", problem)
	}
	for _, r := range contentType {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) {
			return "", fmt.Errorf("upload content type must not contain control characters")
		}
	}
	// A Blob drops a type with any other character, so the SDK refuses it too.
	if !plakysdk.IsPrintableASCII(contentType) {
		return "", fmt.Errorf("upload content type must use printable ASCII only")
	}
	mediaType, ok := normalizeMediaType(contentType)
	if !ok {
		return "", fmt.Errorf("upload content type must be a valid media type")
	}
	return mediaType, nil
}

// normalizeMediaType is the SDK's normalizeUploadMediaType: the type and the
// parameter names are lower-cased and the spaces around them dropped, and every
// parameter is sent in the order and with the value it was given. The mime
// package would sort the parameters, requote their values and drop what it
// cannot read.
func normalizeMediaType(contentType string) (string, bool) {
	segments, ok := splitMediaType(strings.TrimSpace(contentType))
	if !ok {
		return "", false
	}
	head := strings.TrimRight(segments[0], " ")
	kind, subtype, found := strings.Cut(head, "/")
	if !found || !isMediaToken(kind) || !isMediaToken(subtype) {
		return "", false
	}
	var normalized strings.Builder
	normalized.WriteString(strings.ToLower(head))
	for _, segment := range segments[1:] {
		name, value, found := strings.Cut(segment, "=")
		name, value = strings.TrimSpace(name), strings.TrimSpace(value)
		if !found || !isMediaToken(name) || !isMediaParameterValue(value) {
			return "", false
		}
		normalized.WriteString(";" + strings.ToLower(name) + "=" + value)
	}
	return normalized.String(), true
}

// splitMediaType cuts at each semicolon outside a quoted string.
func splitMediaType(value string) ([]string, bool) {
	var segments []string
	start, quoted, escaped := 0, false, false
	for index := 0; index < len(value); index++ {
		switch character := value[index]; {
		case escaped:
			escaped = false
		case character == '\\' && quoted:
			escaped = true
		case character == '"':
			quoted = !quoted
		case character == ';' && !quoted:
			segments = append(segments, value[start:index])
			start = index + 1
		}
	}
	return append(segments, value[start:]), !quoted && !escaped
}

func isMediaToken(value string) bool {
	return value != "" && !strings.ContainsFunc(value, func(r rune) bool {
		return r <= ' ' || r >= 0x7f || strings.ContainsRune(`"(),/:;<=>?@[\]{}`, r)
	})
}

func isMediaParameterValue(value string) bool {
	if isMediaToken(value) {
		return true
	}
	if len(value) < 2 || value[0] != '"' || value[len(value)-1] != '"' {
		return false
	}
	for index := 1; index < len(value)-1; index++ {
		if value[index] == '"' && value[index-1] != '\\' {
			return false
		}
	}
	return true
}

func confirmationFlag(cmd *cobra.Command) error {
	confirmed, err := cmd.Flags().GetBool("confirm")
	if err != nil {
		return err
	}
	if !confirmed {
		return fmt.Errorf("--confirm is required for this destructive raw operation")
	}
	return nil
}

func emitVoid(cmd *cobra.Command) error {
	jsonMode, err := cmd.Flags().GetBool("json")
	if err == nil && jsonMode {
		return EmitJSON(cmd, map[string]any{"ok": true})
	}
	_, err = fmt.Fprintln(cmd.OutOrStdout(), "ok")
	return err
}

type uploadReader struct {
	file      *os.File
	remaining int64
}

func (r *uploadReader) Close() error { return r.file.Close() }

func (r *uploadReader) Read(p []byte) (int, error) {
	n, err := r.file.Read(p[:min(int64(len(p)), r.remaining+1)])
	if int64(n) > r.remaining {
		n = int(r.remaining)
		err = fmt.Errorf("upload exceeds the %d-byte limit", MaxUploadBytes)
	}
	r.remaining -= int64(n)
	return n, err
}
