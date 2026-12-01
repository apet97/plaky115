package cli

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestMustIDPreservesExactJSONIntegers(t *testing.T) {
	for _, test := range []struct {
		value any
		want  string
	}{
		{json.Number("9007199254740992"), "9007199254740992"},
		{json.Number("9223372036854775807"), "9223372036854775807"},
	} {
		got, err := mustID(test.value)
		if err != nil || got != test.want {
			t.Fatalf("mustID(%v) = %q, %v", test.value, got, err)
		}
	}
	for _, value := range []any{-1.0, 9007199254740992.0, 1.5, json.Number("01"), "9223372036854775808", json.Number("-9223372036854775808"), int64(-1)} {
		if _, err := mustID(value); err == nil {
			t.Fatalf("mustID(%v) succeeded", value)
		}
	}
}

func TestDrainPagedRejectsEmptyPageWithHasMore(t *testing.T) {
	calls := 0
	_, err := drainPaged(200, func(page, pageSize int) (any, error) {
		calls++
		if pageSize != 200 {
			t.Fatalf("page size = %d, want 200", pageSize)
		}
		return map[string]any{"data": []any{}, "hasMore": true}, nil
	})
	if err == nil || !strings.Contains(err.Error(), "empty while hasMore was true") {
		t.Fatalf("drainPaged error = %v", err)
	}
	if calls != 1 {
		t.Fatalf("drainPaged made %d calls, want 1", calls)
	}
}

func TestAListEntryThatIsNoObjectHasTheStatusOfAFailedRequest(t *testing.T) {
	const board = " --space-id 1 --board-id 2"
	for command, body := range map[string]string{
		"fields-list" + board:                      `{"fields":[null]}`,
		"items-export --format csv" + board:        `{"data":[null],"hasMore":false}`,
		"items-export" + board:                     `{"data":[null],"hasMore":false}`,
		"find --query x --type space":              `{"data":[null],"hasMore":false}`,
		"find --query x --type board --space-id 1": `{"data":[null],"hasMore":false}`,
		"find --query x --type item" + board:       `{"data":[null],"hasMore":false}`,
		"workspace-map":                            `{"data":[null],"hasMore":false}`,
		"item-groups-list" + board:                 `{"data":[null],"hasMore":false}`,
	} {
		useWorkflowTransport(t, func(*http.Request) (*http.Response, error) { return workflowResponse(200, body), nil })
		var stdout, stderr bytes.Buffer
		if code := Run(strings.Fields(command), &stdout, &stderr); code != ExitAPI || !strings.Contains(stderr.String(), "expected JSON object") {
			t.Errorf("%s: exit %d, stderr %q", command, code, &stderr)
		}
	}
}
