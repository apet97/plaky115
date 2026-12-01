package plakydx

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/apet97/plaky115-cli/internal/plakysdk"
	"github.com/spf13/cobra"
)

func TestJSONBodyFlagParsesInlineAndRequiresConfiguredBody(t *testing.T) {
	cmd := helperCommand()
	if _, err := jsonBodyFlag(cmd, plakysdk.BodySchema{Required: true}); err == nil || !strings.Contains(err.Error(), "--body is required") {
		t.Fatalf("missing body error = %v", err)
	}
	if err := cmd.Flags().Set("body", `{"count":9007199254740993}`); err != nil {
		t.Fatal(err)
	}
	value, err := jsonBodyFlag(cmd, plakysdk.BodySchema{Required: true})
	if err != nil {
		t.Fatal(err)
	}
	record := value.(map[string]any)
	if record["count"].(json.Number).String() != "9007199254740993" {
		t.Fatalf("count = %#v", record["count"])
	}
}

func TestRequiredJSONBodyRejectsNonObjectRoots(t *testing.T) {
	for _, raw := range []string{"null", "[]", `"value"`, "1", "true"} {
		cmd := helperCommand()
		if err := cmd.Flags().Set("body", raw); err != nil {
			t.Fatal(err)
		}
		if _, err := jsonBodyFlag(cmd, plakysdk.BodySchema{Required: true}); err == nil || !strings.Contains(err.Error(), "JSON object") {
			t.Fatalf("body %s error = %v", raw, err)
		}
	}
}

func TestParseBodyRejectsDuplicateKeysAtJSONPointer(t *testing.T) {
	cmd := helperCommand()
	_, err := ParseBody(cmd, `{"nested":{"value":1,"value":2}}`)
	if err == nil || !strings.Contains(err.Error(), "/nested/value") {
		t.Fatalf("duplicate key error = %v", err)
	}
	if strings.Contains(err.Error(), "2") {
		t.Fatalf("duplicate key error echoed body content: %v", err)
	}
}

func TestParseBodyRejectsTrailingValuesDepthAndOverflow(t *testing.T) {
	cmd := helperCommand()
	if _, err := ParseBody(cmd, "{} {}\n"); err == nil || !strings.Contains(err.Error(), "multiple JSON values") {
		t.Fatalf("trailing value error = %v", err)
	}

	deep := strings.Repeat("[", MaxJSONDepth+1) + "0" + strings.Repeat("]", MaxJSONDepth+1)
	if _, err := ParseBody(cmd, deep); err == nil || !strings.Contains(err.Error(), "maximum nesting depth") {
		t.Fatalf("depth error = %v", err)
	}

	oversized := strings.Repeat("x", MaxJSONBytes+1)
	if _, err := ParseBody(cmd, oversized); err == nil || !strings.Contains(err.Error(), "byte limit") {
		t.Fatalf("overflow error = %v", err)
	}
	if _, err := ParseBody(cmd, `{}`); err != nil {
		t.Fatalf("valid empty object error = %v", err)
	}
}

func TestOpenUploadFlagStreamsFileAndDefaultsFilename(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fixture.bin")
	if err := os.WriteFile(path, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := helperCommand()
	if err := cmd.Flags().Set("file", path); err != nil {
		t.Fatal(err)
	}
	upload, err := openUploadFlag(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if upload.FileName != "fixture.bin" || upload.ContentType != "application/octet-stream" {
		t.Fatalf("upload metadata = %#v", upload)
	}
	got, err := io.ReadAll(upload.Reader)
	if err != nil || string(got) != "fixture" {
		t.Fatalf("read = %q, %v", got, err)
	}
	if err := upload.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := upload.Reader.Read(make([]byte, 1)); err == nil {
		t.Fatal("regular upload file remained open")
	}
}

func TestOpenUploadFlagRequiresStdinFilenameAndDoesNotCloseStdin(t *testing.T) {
	cmd := helperCommand()
	stdin := &trackingReader{Reader: *strings.NewReader("stream")}
	cmd.SetIn(stdin)
	if err := cmd.Flags().Set("file", "-"); err != nil {
		t.Fatal(err)
	}
	if _, err := openUploadFlag(cmd); err == nil || !strings.Contains(err.Error(), "--filename") {
		t.Fatalf("stdin filename error = %v", err)
	}
	if err := cmd.Flags().Set("filename", "stdin.txt"); err != nil {
		t.Fatal(err)
	}
	upload, err := openUploadFlag(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if err := upload.Close(); err != nil {
		t.Fatal(err)
	}
	if stdin.closed {
		t.Fatal("stdin was closed")
	}
}

func TestValidateUploadMetadataMatchesUploadPolicy(t *testing.T) {
	got, err := ValidateUploadMetadata(strings.Repeat("a", MaxUploadFilenameBytes), "TEXT/PLAIN; CHARSET=utf-8")
	if err != nil {
		t.Fatal(err)
	}
	if got != "text/plain;charset=utf-8" {
		t.Fatalf("normalized media type = %q", got)
	}

	for _, test := range []struct {
		name     string
		fileName string
		media    string
	}{
		{name: "filename too long", fileName: strings.Repeat("a", MaxUploadFilenameBytes+1), media: "text/plain"},
		{name: "multibyte filename too long", fileName: strings.Repeat("é", 128), media: "text/plain"},
		{name: "path separator", fileName: "dir/file.txt", media: "text/plain"},
		{name: "current directory segment", fileName: ".", media: "text/plain"},
		{name: "parent directory segment", fileName: "..", media: "text/plain"},
		{name: "control character", fileName: "line\nfeed.txt", media: "text/plain"},
		{name: "invalid media type", fileName: "file.txt", media: "text/plain\r\n"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if _, err := ValidateUploadMetadata(test.fileName, test.media); err == nil {
				t.Fatal("metadata unexpectedly accepted")
			}
		})
	}
}

func TestConfirmationAndVoidOutput(t *testing.T) {
	cmd := helperCommand()
	var output bytes.Buffer
	cmd.SetOut(&output)
	if err := confirmationFlag(cmd); err == nil {
		t.Fatal("missing confirmation succeeded")
	}
	if err := cmd.Flags().Set("confirm", "true"); err != nil {
		t.Fatal(err)
	}
	if err := confirmationFlag(cmd); err != nil {
		t.Fatal(err)
	}
	if err := emitVoid(cmd); err != nil {
		t.Fatal(err)
	}
	if output.String() != "ok\n" {
		t.Fatalf("text receipt = %q", output.String())
	}
	output.Reset()
	if err := cmd.Flags().Set("json", "true"); err != nil {
		t.Fatal(err)
	}
	if err := emitVoid(cmd); err != nil {
		t.Fatal(err)
	}
	if output.String() != "{\n  \"ok\": true\n}\n" {
		t.Fatalf("json receipt = %q", output.String())
	}
}

type trackingReader struct {
	strings.Reader
	closed bool
}

func (reader *trackingReader) Close() error {
	reader.closed = true
	return nil
}

func TestDecimalFlagValuesKeepPflagAccessorsAndRejectOtherSpellings(t *testing.T) {
	cmd := &cobra.Command{Use: "fixture"}
	cmd.Flags().Var(DecimalInt(), "page", "")
	cmd.Flags().Var(DecimalInt64(), "cursor", "")
	if page, err := optionalIntFlag(cmd, "page", 1, 10); err != nil || page != 0 {
		t.Fatalf("unset page = %d, %v", page, err)
	}
	if cursor, err := optionalInt64Flag(cmd, "cursor"); err != nil || cursor != nil {
		t.Fatalf("unset cursor = %v, %v", cursor, err)
	}
	for flag, accepted := range map[string][]string{
		"page":   {"0", "7", "-7", "9007199254740991", "-9007199254740991"},
		"cursor": {"0", "7", "9223372036854775807"},
	} {
		for _, text := range accepted {
			if err := cmd.Flags().Set(flag, text); err != nil {
				t.Fatalf("--%s %s: %v", flag, text, err)
			}
		}
	}
	if page, err := cmd.Flags().GetInt("page"); err != nil || page != -9007199254740991 {
		t.Fatalf("page = %d, %v", page, err)
	}
	if cursor, err := optionalInt64Flag(cmd, "cursor"); err != nil || cursor == nil || *cursor != 9223372036854775807 {
		t.Fatalf("cursor = %v, %v", cursor, err)
	}
	for flag, rejected := range map[string][]string{
		"page":   {"9007199254740992", "-9007199254740992", "0x10", "0b1", "1_0", "010", "+1", "-0", "1.0", "1e1", " 1", ""},
		"cursor": {"-1", "9223372036854775808", "0x10", "0b1", "1_0", "010", "+1", "-0", "1.0", "1e1", " 1", ""},
	} {
		for _, text := range rejected {
			if err := cmd.Flags().Set(flag, text); err == nil || !strings.Contains(err.Error(), "canonical decimal integer") {
				t.Fatalf("--%s %q: %v", flag, text, err)
			}
		}
	}
}

func TestPointerFlagsTellAGivenZeroFromAFlagNotGiven(t *testing.T) {
	cmd := &cobra.Command{Use: "fixture"}
	cmd.Flags().String("note", "", "")
	cmd.Flags().Var(DecimalInt(), "offset", "")
	if note, err := optionalStringPointerFlag(cmd, "note"); err != nil || note != nil {
		t.Fatalf("unset note = %v, %v", note, err)
	}
	if offset, err := optionalIntPointerFlag(cmd, "offset", 0, 100); err != nil || offset != nil {
		t.Fatalf("unset offset = %v, %v", offset, err)
	}
	for flag, text := range map[string]string{"note": "", "offset": "0"} {
		if err := cmd.Flags().Set(flag, text); err != nil {
			t.Fatal(err)
		}
	}
	if note, err := optionalStringPointerFlag(cmd, "note"); err != nil || note == nil || *note != "" {
		t.Fatalf("note given as an empty string = %v, %v", note, err)
	}
	if offset, err := optionalIntPointerFlag(cmd, "offset", 0, 100); err != nil || offset == nil || *offset != 0 {
		t.Fatalf("offset given as 0 = %v, %v", offset, err)
	}
	for text, want := range map[string]string{"-1": "--offset must be at least 0", "101": "--offset must be at most 100"} {
		if err := cmd.Flags().Set("offset", text); err != nil {
			t.Fatal(err)
		}
		if _, err := optionalIntPointerFlag(cmd, "offset", 0, 100); err == nil || err.Error() != want {
			t.Fatalf("--offset %s: %v", text, err)
		}
	}
}

func helperCommand() *cobra.Command {
	cmd := &cobra.Command{Use: "fixture"}
	cmd.Flags().String("body", "", "")
	cmd.Flags().String("file", "", "")
	cmd.Flags().String("filename", "", "")
	cmd.Flags().String("content-type", "", "")
	cmd.Flags().Bool("confirm", false, "")
	cmd.Flags().Bool("json", false, "")
	return cmd
}

func TestOpenUploadLimitsGrowthOnOriginalDescriptor(t *testing.T) {
	path := filepath.Join(t.TempDir(), "upload")
	if err := os.WriteFile(path, []byte("a"), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := helperCommand()
	if err := cmd.Flags().Set("file", path); err != nil {
		t.Fatal(err)
	}
	upload, err := OpenUpload(cmd)
	if err != nil {
		t.Fatal(err)
	}
	defer upload.Close()
	if err := os.Truncate(path, MaxUploadBytes+1); err != nil {
		t.Fatal(err)
	}
	n, err := io.Copy(io.Discard, upload.Reader)
	if n != MaxUploadBytes || err == nil || !strings.Contains(err.Error(), "byte limit") {
		t.Fatalf("copied %d, err %v", n, err)
	}
}

func TestReadBoundedStdinCancellationStopsPipeReader(t *testing.T) {
	for i := 0; i < 32; i++ {
		reader, writer := io.Pipe()
		ctx, cancel := context.WithCancel(t.Context())
		cmd := helperCommand()
		cmd.SetContext(ctx)
		cmd.SetIn(reader)
		done := make(chan error, 1)
		go func() {
			_, err := ReadBoundedStdin(cmd, 64, "stdin")
			done <- err
		}()
		if _, err := writer.Write([]byte("first")); err != nil {
			reader.Close()
			writer.Close()
			cancel()
			t.Fatal(err)
		}
		cancel()
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				reader.Close()
				writer.Close()
				t.Fatalf("iteration %d read error = %v", i, err)
			}
		case <-time.After(time.Second):
			reader.Close()
			writer.Close()
			t.Fatalf("iteration %d reader did not exit", i)
		}
		go func() {
			_, err := writer.Write([]byte("next"))
			done <- err
		}()
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				reader.Close()
				writer.Close()
				t.Fatalf("iteration %d write after cancellation = %v", i, err)
			}
		case <-time.After(time.Second):
			reader.Close()
			writer.Close()
			t.Fatalf("iteration %d write still blocked after cancellation", i)
		}
		reader.Close()
		writer.Close()
	}
}

type observedFileReader struct {
	*os.File
	started chan struct{}
}

func (r *observedFileReader) Read(p []byte) (int, error) {
	close(r.started)
	return r.File.Read(p)
}

func pipeWithDeadline(t *testing.T) (reader, writer *os.File) {
	t.Helper()
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reader.Close(); _ = writer.Close() })
	if err := reader.SetReadDeadline(time.Time{}); errors.Is(err, os.ErrNoDeadline) {
		t.Skip("a pipe has no deadline on this system")
	}
	return reader, writer
}

func TestReadBoundedStdinClearsFileDeadlineAfterCancel(t *testing.T) {
	reader, writer := pipeWithDeadline(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	cmd := helperCommand()
	cmd.SetContext(ctx)
	started := make(chan struct{})
	cmd.SetIn(&observedFileReader{reader, started})
	done := make(chan error, 1)
	go func() {
		_, err := ReadBoundedStdin(cmd, 64, "stdin")
		done <- err
	}()
	<-started
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("read error = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("file read did not exit")
	}
	if _, err := writer.Write([]byte("next")); err != nil {
		t.Fatal(err)
	}
	writer.Close()
	data, err := io.ReadAll(reader)
	if string(data) != "next" || err != nil {
		t.Fatalf("read after cancellation = %q, %v", data, err)
	}
}

type blockingReader struct {
	reader  io.Reader
	started chan struct{}
}

func (r *blockingReader) Read(p []byte) (int, error) {
	select {
	case <-r.started:
	default:
		close(r.started)
	}
	return r.reader.Read(p)
}

type failingDeadlineReader struct {
	reader         io.Reader
	allowZeroClear bool
}

func (r *failingDeadlineReader) Read(p []byte) (int, error) {
	return r.reader.Read(p)
}

func (r *failingDeadlineReader) SetReadDeadline(t time.Time) error {
	if r.allowZeroClear && t.IsZero() {
		return nil
	}
	return os.ErrNoDeadline
}

func TestReadBoundedStdinPreservesExistingFileDeadline(t *testing.T) {
	reader, _ := pipeWithDeadline(t)
	if err := reader.SetReadDeadline(time.Now().Add(30 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	cmd := helperCommand()
	cmd.SetContext(t.Context())
	cmd.SetIn(reader)
	done := make(chan error, 1)
	go func() {
		_, err := ReadBoundedStdin(cmd, 64, "stdin")
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("read error = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("existing file read deadline was cleared")
	}
}

func TestReadBoundedStdinCancelsNonInterruptibleReaders(t *testing.T) {
	cases := []struct {
		name string
		wrap func(io.Reader) io.Reader
	}{
		{name: "buffered wrapper", wrap: func(r io.Reader) io.Reader { return bufio.NewReader(r) }},
		{name: "unsupported deadline", wrap: func(r io.Reader) io.Reader { return &failingDeadlineReader{reader: r} }},
		{name: "failing non-zero deadline", wrap: func(r io.Reader) io.Reader { return &failingDeadlineReader{reader: r, allowZeroClear: true} }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			reader, writer := io.Pipe()
			defer reader.Close()
			defer writer.Close()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			started := make(chan struct{})
			cmd := helperCommand()
			cmd.SetContext(ctx)
			cmd.SetIn(tc.wrap(&blockingReader{reader: reader, started: started}))
			done := make(chan error, 1)
			go func() {
				_, err := ReadBoundedStdin(cmd, 64, "stdin")
				done <- err
			}()
			<-started
			cancel()
			select {
			case err := <-done:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("read error = %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("non-interruptible read did not exit")
			}
		})
	}
}
