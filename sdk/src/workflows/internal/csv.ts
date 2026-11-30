import { PlakyMaterializationLimitError, utf8ByteLength, type PageCursor } from "../../runtime/chunks.js";
import { PlakyError } from "../../runtime/errors.js";
import { sourceNumber } from "../../runtime/internal/responses.js";

// The ItemResponse keys without fields, whose entries are the per-field columns.
const streamingItemKeys = [
  "archived", "board", "commentCount", "createdAt", "createdBy", "deleted", "deletedAt",
  "fileCount", "group", "id", "parent", "ranking", "space", "subitems", "subscribedTeams", "subscribedUsers", "title",
];

export class PlakyCsvSchemaChangeError extends PlakyError {
  readonly code = "schema-change";

  constructor(readonly cursor: PageCursor, readonly key: string) {
    super(`CSV schema changed at page ${cursor.page}, index ${cursor.index}.`);
  }
}

export type ItemExportCsvSchema = readonly Readonly<{ name: string; key?: string | undefined }>[];

export type CsvSafety = "spreadsheet" | "safe" | "raw";

type JsonRecord = Record<string, unknown>;

type FieldDescriptor = {
  identity: string;
  key?: string | undefined;
  label: string;
};

export type CsvSchema = {
  topKeys: string[];
  descriptors: FieldDescriptor[];
  identities: ReadonlySet<string>;
};

export function createItemsCsvSchema(items: JsonRecord[], fieldDefinitions: readonly JsonRecord[] = []): CsvSchema {
  const descriptors = new Map<string, FieldDescriptor>();
  const missingOccurrences = new Map<string, number>();

  for (const definition of fieldDefinitions) {
    const label = fieldLabel(definition);
    if (label === "") continue;
    const key = typeof definition["key"] === "string" && definition["key"] !== "" ? definition["key"] : undefined;
    const identity = fieldIdentity(key, label, missingOccurrences);
    if (!descriptors.has(identity)) descriptors.set(identity, { identity, key, label });
  }
  for (const item of items) collectFieldValues(item, descriptors);
  return orderedSchema(streamingItemKeys, descriptors);
}

function orderedSchema(topKeys: string[], descriptors: Map<string, FieldDescriptor>): CsvSchema {
  const ordered = Array.from(descriptors.values()).sort((left, right) => compareText(left.label, right.label) || compareText(left.identity, right.identity));
  return { topKeys, descriptors: ordered, identities: new Set(descriptors.keys()) };
}

export function renderItemsCsvChunk(items: JsonRecord[], safety: CsvSafety, schema: CsvSchema, includeHeader: boolean, cursor?: PageCursor): string {
  if (items.length === 0 && !includeHeader) return "";
  const lines = [];
  if (includeHeader) lines.push(csvHeader(schema, safety));
  for (const item of items) {
    const values = collectFieldValues(item);
    if (cursor) {
      for (const key of Object.keys(item)) {
        if (key !== "fields" && !schema.topKeys.includes(key) && item[key] != null) throw new PlakyCsvSchemaChangeError(cursor, key);
      }
      for (const [identity, field] of values) {
        if (!schema.identities.has(identity) && field["value"] != null) throw new PlakyCsvSchemaChangeError(cursor, identity);
      }
    }
    const row = [
      ...schema.topKeys.map((key) => formatProperty(item, key, safety)),
      ...schema.descriptors.map((descriptor) => formatProperty(values.get(descriptor.identity), "value", safety)),
    ];
    lines.push(row.map(quoteCsv).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export class MaterializedCsv {
  private readonly items: JsonRecord[] = [];
  private readonly topKeys = new Set<string>();
  private readonly fields = new Map<string, FieldDescriptor>();
  private schema: CsvSchema = orderedSchema([], this.fields);
  private headerBytes = 1;
  private cellBytes = 0;

  constructor(private readonly safety: CsvSafety, private readonly maxBytes: number) {}

  append(item: JsonRecord): void {
    const previousColumns = this.topKeys.size + this.fields.size;
    for (const key of Object.keys(item)) {
      if (key === "fields") continue;
      this.topKeys.add(key);
      this.cellBytes += utf8ByteLength(quoteCsv(formatProperty(item, key, this.safety)));
    }
    for (const field of collectFieldValues(item, this.fields).values()) {
      this.cellBytes += utf8ByteLength(quoteCsv(formatProperty(field, "value", this.safety)));
    }
    const columns = this.topKeys.size + this.fields.size;
    if (previousColumns !== columns) {
      this.schema = orderedSchema([...this.topKeys].sort(compareText), this.fields);
      this.headerBytes = utf8ByteLength(csvHeader(this.schema, this.safety)) + 1;
    }
    const rowDelimiters = Math.max(1, columns) * (this.items.length + 1);
    if (this.headerBytes + this.cellBytes + rowDelimiters > this.maxBytes) {
      throw new PlakyMaterializationLimitError("bytes", this.maxBytes);
    }
    this.items.push(item);
  }

  render(): string {
    return this.items.length === 0 ? "" : renderItemsCsvChunk(this.items, this.safety, this.schema, true);
  }
}

function collectFieldValues(item: JsonRecord, descriptors?: Map<string, FieldDescriptor>): Map<string, JsonRecord> {
  const values = new Map<string, JsonRecord>();
  const missingOccurrences = new Map<string, number>();
  if (!Array.isArray(item["fields"])) return values;

  for (const value of item["fields"]) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
    const field = value as JsonRecord;
    const key = typeof field["key"] === "string" && field["key"] !== "" ? field["key"] : undefined;
    const label = fieldLabel(field);
    if (label === "") continue;
    const identity = fieldIdentity(key, label, missingOccurrences);
    if (descriptors && !descriptors.has(identity)) descriptors.set(identity, { identity, key, label });
    if (!values.has(identity)) values.set(identity, field);
  }
  return values;
}

function fieldIdentity(key: string | undefined, label: string, occurrences: Map<string, number>): string {
  if (key !== undefined) return `key:${key}`;
  const occurrence = (occurrences.get(label) ?? 0) + 1;
  occurrences.set(label, occurrence);
  return `missing:${label}:${occurrence}`;
}

function csvHeader(schema: CsvSchema, safety: CsvSafety): string {
  const used = new Set<string>();
  function reserve(label: string): string {
    const column = uniqueColumn(label, used);
    used.add(column);
    return column;
  }

  const columns = schema.topKeys.map((key) => reserve(formatCell(key, safety)));
  const topColumns = new Set(columns);
  const labels = schema.descriptors.map(({ label }) => formatCell(label, safety));
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  let missingIndex = 0;
  for (const [index, descriptor] of schema.descriptors.entries()) {
    const label = labels[index]!;
    const qualifier = descriptor.key ?? `#${++missingIndex}`;
    const collides = topColumns.has(label) || counts.get(label)! > 1;
    columns.push(reserve(collides ? `${label} [${qualifier}]` : label));
  }
  return columns.map(quoteCsv).join(",");
}

function fieldLabel(field: JsonRecord): string {
  for (const key of ["name", "title", "key"] as const) {
    const value = field[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

function uniqueColumn(base: string, used: Set<string>): string {
  if (!used.has(base)) return base;
  for (let index = 1; ; index++) {
    const candidate = `${base} [#${index}]`;
    if (!used.has(candidate)) return candidate;
  }
}

function formatProperty(record: JsonRecord | undefined, key: string, safety: CsvSafety): string {
  if (!record || !Object.hasOwn(record, key)) return "";
  const value = record[key];
  return sourceNumber(record, key, value) ?? formatCell(value, safety);
}

function formatCell(value: unknown, safety: CsvSafety): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return safety !== "raw" ? protectSpreadsheetString(value) : value;
  if (typeof value === "number") return Number.isFinite(value) ? canonicalJson(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  return canonicalJson(value);
}

function protectSpreadsheetString(value: string): string {
  if (value === "") return value;
  if (value[0] === "\t" || value[0] === "\r" || value[0] === "\n") return `'${value}`;
  const first = value.replace(/^[ \t]+/, "")[0];
  return first === "=" || first === "+" || first === "-" || first === "@" ? `'${value}` : value;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(Number.isFinite(value) ? value : null);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map((entry, index) => sourceNumber(value, String(index), entry) ?? canonicalJson(entry)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as JsonRecord;
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(compareText)
      .map((key) => `${JSON.stringify(key)}:${sourceNumber(record, key, record[key]) ?? canonicalJson(record[key])}`);
    return `{${entries.join(",")}}`;
  }
  return "null";
}

function quoteCsv(value: string): string {
  return /[",\r\n]/.test(value) || /^\s/u.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
