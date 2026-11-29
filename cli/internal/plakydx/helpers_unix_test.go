//go:build unix

package plakydx

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestOpenUploadRejectsFIFOWithoutBlocking(t *testing.T) {
	path := filepath.Join(t.TempDir(), "upload.fifo")
	if err := syscall.Mkfifo(path, 0600); err != nil {
		t.Fatal(err)
	}
	cmd := helperCommand()
	if err := cmd.Flags().Set("file", path); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := OpenUpload(cmd)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "--file must name a regular file") {
			t.Fatalf("err = %v", err)
		}
	case <-time.After(time.Second):
		// Opening the write end releases the blocked open so the goroutine ends.
		if writer, err := os.OpenFile(path, os.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
			writer.Close()
		}
		t.Fatal("OpenUpload blocked opening a FIFO that has no writer")
	}
}
