package cli

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// itemResponseColumns are the top-level columns every export has: the
// ItemResponse keys other than fields, whose entries are the per-field columns.
var itemResponseColumns = []string{
	"archived", "board", "commentCount", "createdAt", "createdBy", "deleted", "deletedAt",
	"fileCount", "group", "id", "parent", "ranking", "space", "subitems",
	"subscribedTeams", "subscribedUsers", "title",
}

type csvFieldDescriptor struct {
	identity     string
	key          string
	label        string
	missingIndex int
	column       string
}

type csvRenderer struct {
	header      []string
	byIdentity  map[string]*csvFieldDescriptor
	buffer      bytes.Buffer
	writer      *csv.Writer
	safety      string
	topKeys     []string
	descriptors []*csvFieldDescriptor
}

func newCSVRenderer(items []map[string]any, board any, safety string) *csvRenderer {
	topSet := map[string]struct{}{}
	for _, key := range itemResponseColumns {
		topSet[key] = struct{}{}
	}
	descriptors := map[string]*csvFieldDescriptor{}
	if record, ok := board.(map[string]any); ok {
		if fields, ok := record["fields"].([]any); ok {
			for _, value := range fields {
				field, ok := value.(map[string]any)
				if !ok {
					continue
				}
				registerCSVDescriptor(field, descriptors)
			}
		}
	}
	for _, item := range items {
		for key := range item {
			if key != "fields" {
				topSet[key] = struct{}{}
			}
		}
		collectCSVFieldValues(item, descriptors, true)
	}
	return finalizeCSVSchema(topSet, descriptors, safety)
}

type csvSchemaChangeError struct {
	Page, Index int
	Column      string
}

func (e *csvSchemaChangeError) Error() string {
	return fmt.Sprintf("CSV schema changed: no column for %q; resume with --page %d --page-index %d", e.Column, e.Page, e.Index)
}

func (r *csvRenderer) renderRow(item map[string]any, page, index int) ([]byte, error) {
	for key, value := range item {
		if _, found := slices.BinarySearch(r.topKeys, key); !found && value != nil && key != "fields" {
			return nil, &csvSchemaChangeError{Page: page, Index: index, Column: key}
		}
	}
	values := collectCSVFieldValues(item, r.byIdentity, false)
	for identity, value := range values {
		if r.byIdentity[identity] == nil && value != nil {
			return nil, &csvSchemaChangeError{Page: page, Index: index, Column: identity}
		}
	}
	row := make([]string, 0, len(r.topKeys)+len(r.descriptors))
	for _, key := range r.topKeys {
		value, err := formatCSVCell(item[key], r.safety)
		if err != nil {
			return nil, err
		}
		row = append(row, value)
	}
	for _, descriptor := range r.descriptors {
		value, err := formatCSVCell(values[descriptor.identity], r.safety)
		if err != nil {
			return nil, err
		}
		row = append(row, value)
	}
	return r.record(row)
}

func (r *csvRenderer) record(row []string) ([]byte, error) {
	r.buffer.Reset()
	if err := r.writer.Write(row); err != nil {
		return nil, err
	}
	r.writer.Flush()
	return r.buffer.Bytes(), r.writer.Error()
}

func registerCSVDescriptor(field map[string]any, descriptors map[string]*csvFieldDescriptor) {
	key, _ := field["key"].(string)
	label := csvFieldLabel(field)
	if label == "" {
		return
	}
	identity := "key:" + key
	if key == "" {
		identity = "missing:" + label + ":" + strconv.Itoa(nextMissingCSVIndex(label, descriptors))
	}
	if _, exists := descriptors[identity]; !exists {
		descriptors[identity] = &csvFieldDescriptor{identity: identity, key: key, label: label}
	}
}

func nextMissingCSVIndex(label string, descriptors map[string]*csvFieldDescriptor) int {
	max := 0
	prefix := "missing:" + label + ":"
	for identity := range descriptors {
		if !strings.HasPrefix(identity, prefix) {
			continue
		}
		value, err := strconv.Atoi(strings.TrimPrefix(identity, prefix))
		if err == nil && value > max {
			max = value
		}
	}
	return max + 1
}

func finalizeCSVSchema(topSet map[string]struct{}, descriptorByIdentity map[string]*csvFieldDescriptor, safety string) *csvRenderer {
	topKeys := sortedSetKeys(topSet)
	descriptors := make([]*csvFieldDescriptor, 0, len(descriptorByIdentity))
	for _, descriptor := range descriptorByIdentity {
		descriptors = append(descriptors, descriptor)
	}
	sort.Slice(descriptors, func(i, j int) bool {
		if descriptors[i].label != descriptors[j].label {
			return descriptors[i].label < descriptors[j].label
		}
		return descriptors[i].identity < descriptors[j].identity
	})

	missingIndex := 0
	labelCounts := map[string]int{}
	for _, descriptor := range descriptors {
		if safety != "raw" {
			descriptor.label = protectSpreadsheetString(descriptor.label)
		}
		labelCounts[descriptor.label]++
		if descriptor.key == "" {
			missingIndex++
			descriptor.missingIndex = missingIndex
		}
	}
	used := map[string]struct{}{}
	header := make([]string, 0, len(topKeys)+len(descriptors))
	for _, key := range topKeys {
		if safety != "raw" {
			key = protectSpreadsheetString(key)
		}
		column := uniqueCSVColumn(key, used)
		used[column] = struct{}{}
		header = append(header, column)
	}
	for _, descriptor := range descriptors {
		base := descriptor.label
		_, topCollision := used[descriptor.label]
		if topCollision || labelCounts[descriptor.label] > 1 {
			if descriptor.key != "" {
				base = fmt.Sprintf("%s [%s]", descriptor.label, descriptor.key)
			} else {
				base = fmt.Sprintf("%s [#%d]", descriptor.label, descriptor.missingIndex)
			}
		}
		descriptor.column = uniqueCSVColumn(base, used)
		used[descriptor.column] = struct{}{}
		header = append(header, descriptor.column)
	}
	r := &csvRenderer{header: header, byIdentity: descriptorByIdentity, topKeys: topKeys, descriptors: descriptors, safety: safety}
	r.writer = csv.NewWriter(&r.buffer)
	return r
}

func collectCSVFieldValues(item map[string]any, descriptors map[string]*csvFieldDescriptor, register bool) map[string]any {
	values := map[string]any{}
	missingOccurrences := map[string]int{}
	fields, _ := item["fields"].([]any)
	for _, value := range fields {
		field, ok := value.(map[string]any)
		if !ok {
			continue
		}
		key, _ := field["key"].(string)
		label := csvFieldLabel(field)
		if label == "" {
			continue
		}
		identity := "key:" + key
		if key == "" {
			missingOccurrences[label]++
			identity = fmt.Sprintf("missing:%s:%d", label, missingOccurrences[label])
		}
		if _, exists := descriptors[identity]; register && !exists {
			descriptors[identity] = &csvFieldDescriptor{identity: identity, key: key, label: label}
		}
		if _, exists := values[identity]; !exists {
			values[identity] = field["value"]
		}
	}
	return values
}

func csvFieldLabel(field map[string]any) string {
	for _, key := range []string{"name", "title", "key"} {
		if value, ok := field[key].(string); ok && value != "" {
			return value
		}
	}
	return ""
}

func uniqueCSVColumn(base string, used map[string]struct{}) string {
	if _, exists := used[base]; !exists {
		return base
	}
	for index := 1; ; index++ {
		candidate := fmt.Sprintf("%s [#%d]", base, index)
		if _, exists := used[candidate]; !exists {
			return candidate
		}
	}
}

func formatCSVCell(value any, safety string) (string, error) {
	if value == nil {
		return "", nil
	}
	if text, ok := value.(string); ok {
		if safety != "raw" {
			text = protectSpreadsheetString(text)
		}
		return text, nil
	}
	return canonicalJSON(value)
}

func protectSpreadsheetString(value string) string {
	if value == "" {
		return value
	}
	if value[0] == '\t' || value[0] == '\r' || value[0] == '\n' {
		return "'" + value
	}
	trimmed := strings.TrimLeft(value, " \t")
	if trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0])) {
		return "'" + value
	}
	return value
}

func canonicalJSON(value any) (string, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return "", err
	}
	return strings.TrimSuffix(buffer.String(), "\n"), nil
}

func sortedSetKeys(set map[string]struct{}) []string {
	keys := make([]string, 0, len(set))
	for key := range set {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
