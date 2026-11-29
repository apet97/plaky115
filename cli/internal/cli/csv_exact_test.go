package cli

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestCanonicalJSONPreservesExactNumberLexemes(t *testing.T) {
	for _, value := range []string{
		"9007199254740993",
		"9223372036854775807",
		"-9223372036854775808",
		"1.234567890123456789",
		"1e+100",
	} {
		got, err := canonicalJSON(json.Number(value))
		if err != nil {
			t.Fatalf("canonicalJSON(%q): %v", value, err)
		}
		if got != value {
			t.Fatalf("canonicalJSON(%q) = %q", value, got)
		}
	}
}

func TestCanonicalJSONRejectsMalformedNumberLexemes(t *testing.T) {
	for _, value := range []string{"01", "+1", "1.", ".5", "1e", "NaN"} {
		if _, err := canonicalJSON(json.Number(value)); err == nil {
			t.Fatalf("canonicalJSON(%q) unexpectedly succeeded", value)
		}
	}
}

func TestRenderItemsCSVKeepsNestedExactNumbers(t *testing.T) {
	items := []map[string]any{{
		"id":     json.Number("9223372036854775807"),
		"fields": []any{map[string]any{"key": "amount", "value": []any{json.Number("9007199254740993")}}},
	}}
	renderer := newCSVRenderer(items, nil, "raw")
	row, err := renderer.renderRow(items[0], 1, 0)
	output := string(row)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output, "9223372036854775807") || !strings.Contains(output, "9007199254740993") {
		t.Fatalf("CSV lost exact numbers: %s", output)
	}
	if bytes.Contains([]byte(output), []byte("9.223372036854776e+18")) {
		t.Fatalf("CSV used float formatting: %s", output)
	}
}

func TestCSVStreamingHeaderProtectionAndCollisions(t *testing.T) {
	item := map[string]any{"=A1": "first", "'=A1": "second", "fields": []any{map[string]any{"name": "@risk", "key": "a", "value": "=cmd"}, map[string]any{"name": "'@risk", "key": "b", "value": "safe"}}}
	for _, mode := range []string{"spreadsheet", "safe", "raw"} {
		r := newCSVRenderer([]map[string]any{item}, nil, mode)
		var output bytes.Buffer
		header, err := r.record(r.header)
		if err != nil {
			t.Fatal(err)
		}
		output.Write(header)
		row, err := r.renderRow(item, 1, 0)
		if err != nil {
			t.Fatal(err)
		}
		output.Write(row)
		rows, err := csv.NewReader(&output).ReadAll()
		if err != nil || len(rows) != 2 || len(rows[0]) != len(itemResponseColumns)+4 {
			t.Fatalf("rows %v, err %v", rows, err)
		}
		seen := map[string]bool{}
		for _, label := range rows[0] {
			if seen[label] || mode != "raw" && protectSpreadsheetString(label) != label {
				t.Fatalf("%s unsafe or duplicate label %q", mode, label)
			}
			seen[label] = true
		}
		if mode == "raw" && (!seen["=A1"] || !seen["@risk"]) {
			t.Fatalf("raw labels %v", seen)
		}
		before := len(r.byIdentity)
		if _, err := r.renderRow(map[string]any{"fields": []any{map[string]any{"key": "later"}}}, 2, 0); err != nil || len(r.byIdentity) != before {
			t.Fatal("late row changed schema")
		}
	}
}

func TestCSVExportRetainsExactWireNumbers(t *testing.T) {
	useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/items") {
			return workflowResponse(200, `{"data":[{"id":9223372036854775807,"value":[1.234567890123456789,1E+100,9223372036854775807],"fraction":1.234567890123456789,"exponent":1E+100,"link":{"url":"https://x.test/?a=1&b=<2>"}}],"hasMore":false}`), nil
		}
		return workflowResponse(200, `{"fields":[]}`), nil
	})
	out, err := executeRoot(t, "items-export", "--space-id", "1", "--board-id", "2", "--format", "csv")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(strings.NewReader(out)).ReadAll()
	if err != nil || len(rows) != 2 || len(rows[1]) != len(itemResponseColumns)+4 {
		t.Fatalf("rows %v, err %v", rows, err)
	}
	for key, want := range map[string]string{
		"id":       "9223372036854775807",
		"value":    "[1.234567890123456789,1E+100,9223372036854775807]",
		"fraction": "1.234567890123456789",
		"exponent": "1E+100",
		"link":     `{"url":"https://x.test/?a=1&b=<2>"}`,
	} {
		index := slices.Index(rows[0], key)
		if index < 0 || rows[1][index] != want {
			t.Fatalf("column %s: want %q, rows %v", key, want, rows)
		}
	}
}

func TestCSVSchemaAndResumeOnLaterPage(t *testing.T) {
	for _, late := range []string{`"unknown":false`, `"fields":[{"key":"late","value":0}]`} {
		useWorkflowTransport(t, func(r *http.Request) (*http.Response, error) {
			if !strings.HasSuffix(r.URL.Path, "/items") {
				return workflowResponse(200, `{"fields":[{"key":"boardField"}]}`), nil
			}
			switch r.URL.Query().Get("page") {
			case "1":
				return workflowResponse(200, `{"data":[{"id":1,"seedOnly":"seed"}],"hasMore":true}`), nil
			case "2":
				return workflowResponse(200, `{"data":[{"id":2,"archived":false,"fields":[{"key":"boardField","value":"present"}]},{"id":3,`+late+`}],"hasMore":false}`), nil
			default:
				t.Fatal("unexpected page")
				return nil, nil
			}
		})
		args := []string{"items-export", "--space-id", "1", "--board-id", "2", "--format", "csv"}
		var header []string
		for _, resume := range []bool{false, true} {
			if resume {
				args = append(args, "--page", "2", "--page-index", "1")
			}
			out, err := executeRoot(t, args...)
			if err == nil || !strings.Contains(err.Error(), "CSV schema changed") || !strings.Contains(err.Error(), "--page 2 --page-index 1") {
				t.Fatalf("schema error: %v", err)
			}
			rows, err := csv.NewReader(strings.NewReader(out)).ReadAll()
			if err != nil {
				t.Fatal(err)
			}
			if resume {
				if len(rows) != 1 || !slices.Equal(rows[0], header) {
					t.Fatalf("resumed output: %v", rows)
				}
			} else {
				if len(rows) != 3 {
					t.Fatalf("partial output: %v", rows)
				}
				header = rows[0]
				for key, want := range map[string]string{"archived": "false", "boardField": "present", "seedOnly": ""} {
					i := slices.Index(header, key)
					if i < 0 || rows[2][i] != want {
						t.Fatalf("column %s: %v", key, rows)
					}
				}
			}
		}
	}
}
