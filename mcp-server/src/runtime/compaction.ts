import * as sdk from "plaky115";
import { PlakyResponseContractError, redact, redactRecord, utf8ByteLength } from "plaky115";
import { assertPagedResult } from "plaky115/runtime/pagination.js";
import type { MutationErrorSummary, MutationPhase, MutationReceipt, MutationReceiptStatus, UploadValidationCode } from "plaky115";
import type {
  CompactKind, McpRespondOptions, McpScope, McpToolError, McpToolErrorCategory, McpToolErrorEnvelope, McpToolErrorViolation,
} from "./types.js";

type Record_ = Record<string, unknown>;

export const MAX_MCP_RAW_BYTES = 128 * 1024;
export const MAX_MCP_STRUCTURED_BYTES = 1 * 1024 * 1024;

export class McpResponseLimitError extends Error {
  readonly code = "response-too-large";
  readonly maximum: number;

  constructor(maximum = MAX_MCP_STRUCTURED_BYTES) {
    super(`MCP structured response exceeds the ${maximum}-byte limit.`);
    this.name = "McpResponseLimitError";
    this.maximum = maximum;
  }
}

function asRecord(value: unknown): Record_ {
  return value !== null && typeof value === "object" ? (value as Record_) : {};
}

function readArray(record: Record_, key: string): unknown[] {
  const v = record[key];
  return Array.isArray(v) ? v : [];
}

function copyIfPresent(src: Record_, dst: Record_, key: string): void {
  if (src[key] !== undefined) dst[key] = src[key];
}

const compactKeys = {
  item: ["id", "title", "group", "archived", "deleted"],
  comment: ["id", "content", "text", "createdAt", "createdBy", "author"],
  itemGroup: ["id", "title", "color", "ranking"],
  itemFile: ["id", "name", "description", "size", "extension", "fileType", "uploadedBy", "createdAt"],
  downloadLink: ["url", "expiresInSeconds"],
  user: ["id", "name", "email", "type", "status"],
  team: ["id", "title", "allUsersTeam"],
} as const;

export function compactRecord(value: unknown, kind: keyof typeof compactKeys, options: McpRespondOptions = {}): Record_ {
  const record = asRecord(value);
  const out: Record_ = {};
  for (const key of compactKeys[kind]) copyIfPresent(record, out, key);
  addBoundedRaw(out, value, options);
  return out;
}

export function compactBoard(value: unknown, options: McpRespondOptions = {}): Record_ {
  const board = asRecord(value);
  const out: Record_ = {};
  copyIfPresent(board, out, "id");
  copyIfPresent(board, out, "title");
  out["fieldCount"] = readArray(board, "fields").length;
  out["groupCount"] = readArray(board, "groups").length;
  addBoundedRaw(out, value, options);
  return out;
}

export function compactSpace(value: unknown, options: McpRespondOptions = {}): Record_ {
  const space = asRecord(value);
  const out: Record_ = {};
  copyIfPresent(space, out, "id");
  copyIfPresent(space, out, "title");
  out["boards"] = readArray(space, "boards").map((b) => compactBoard(b, withoutRaw(options)));
  addBoundedRaw(out, value, options);
  return out;
}

export function compactWorkspace(value: unknown, options: McpRespondOptions = {}): Record_ {
  if (!Array.isArray(value)) throw new PlakyResponseContractError("workspaceMap", "/", { cause: value });
  const spaces = value;
  const data = spaces.map((spaceValue) => {
    const space = asRecord(spaceValue);
    const boards = readArray(space, "boards").map((boardValue) => compactBoard(boardValue, withoutRaw(options)));
    const summary: Record_ = {};
    copyIfPresent(space, summary, "id");
    copyIfPresent(space, summary, "title");
    summary["boardCount"] = boards.length;
    summary["boards"] = boards;
    return summary;
  });
  const out: Record_ = { data, complete: true, truncated: false };
  Object.assign(out, boundedRaw(value, options));
  return out;
}

export function compactList(value: unknown, kind: CompactKind, options: McpRespondOptions = {}): Record_ {
  const page = assertPagedResult(value, `mcp.compact.${kind}`);
  const compactItems = page.data.map((it) => compactByKind(it, kind, withoutRaw(options)));
  return {
    data: compactItems,
    hasMore: page.hasMore,
    ...boundedRaw(value, options),
  };
}

function compactDetailedList(value: Record_, kind: CompactKind, options: McpRespondOptions): Record_ {
  if (!Array.isArray(value["data"])) throw new Error(`mcp.compact.${kind}: detailed data must be an array`);
  if (typeof value["complete"] !== "boolean" || typeof value["truncated"] !== "boolean") {
    throw new Error(`mcp.compact.${kind}: detailed completeness fields are required`);
  }
  const out: Record_ = {
    data: value["data"].map((item) => compactByKind(item, kind, withoutRaw(options))),
    scanned: value["scanned"],
    matched: value["matched"],
    complete: value["complete"],
    truncated: value["truncated"],
  };
  for (const key of ["continuation", "nextCursor", "nextPage"]) copyIfPresent(value, out, key);
  Object.assign(out, boundedRaw(value, options));
  return out;
}

export function compactByKind(value: unknown, kind: CompactKind, options: McpRespondOptions = {}): unknown {
  if (kind === "workspace") return compactWorkspace(value, options);
  if (Array.isArray(value)) {
    return {
      data: value.map((it) => compactByKind(it, kind, withoutRaw(options))),
      hasMore: false,
      ...boundedRaw(value, options),
    };
  }
  if (isDetailedList(value)) return compactDetailedList(value, kind, options);
  if (isPageLike(value)) {
    return compactList(value, kind, options);
  }
  if (kind === "board") return compactBoard(value, options);
  if (kind === "space") return compactSpace(value, options);
  return kind === "raw" ? value : compactRecord(value, kind, options);
}

function isPageLike(value: unknown): value is Record_ {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.prototype.hasOwnProperty.call(value, "data") || Object.prototype.hasOwnProperty.call(value, "hasMore");
}

function isDetailedList(value: unknown): value is Record_ {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record_;
  return Array.isArray(record["data"]) && ("complete" in record || "truncated" in record || "scanned" in record);
}

function withoutRaw(options: McpRespondOptions): McpRespondOptions {
  return options.includeRaw === true ? { ...options, includeRaw: false } : options;
}

const present = true;
const errorEnvelope = { error: present } satisfies Record<keyof McpToolErrorEnvelope, true>;
const toolError = {
  category: present, name: present, message: present, retryable: present, status: present, code: present, label: present,
  violations: present, path: present, requestId: present, retryAfterMs: present, attempted: present, mayHaveCommitted: present,
  phase: present, receipts: present,
} satisfies Record<keyof McpToolError, true>;
const violation = { fieldName: present, message: present } satisfies Record<keyof McpToolErrorViolation, true>;
const receipt = {
  operation: present, index: present, status: present, attempted: present, mayHaveCommitted: present, phase: present,
  targetIds: present, error: present,
} satisfies Record<keyof MutationReceipt, true>;
const errorSummary = { name: present, message: present } satisfies Record<keyof MutationErrorSummary, true>;
const receiptStatus = {
  planned: present, "request-started": present, completed: present, failed: present, ambiguous: present,
} satisfies Record<MutationReceiptStatus, true>;
const mutationPhase = { preflight: present, request: present, response: present, completed: present } satisfies Record<MutationPhase, true>;
const errorCategory = {
  api: present, timeout: present, connection: present, decode: present, abort: present, validation: present, usage: present, plaky: present,
} satisfies Record<McpToolErrorCategory, true>;
const scope = { read: present, write: present, destructive: present } satisfies Record<McpScope, true>;
const uploadCode = {
  "invalid-filename": present, "invalid-media-type": present, "invalid-base64": present, "upload-too-large": present,
  "invalid-limit": present,
} satisfies Record<UploadValidationCode, true>;
const sdkErrorNames = Object.values(sdk).flatMap((member) =>
  typeof member === "function" && member.prototype instanceof Error ? [member.name] : []);

export const MCP_ENVELOPE_NAMES: ReadonlySet<string> = new Set([
  ...[errorEnvelope, toolError, violation, receipt, errorSummary].flatMap((words) => Object.keys(words)),
  "boards", "complete", "continuation", "data", "destructive", "dryRun", "expiresInSeconds", "fields", "groups", "hasMore", "hits",
  "id", "input", "kind", "matched", "members", "nextPage", "note", "ok", "page", "preview", "raw", "rawOmitted", "reactions",
  "replies", "requiredScopes", "result", "scanned", "score", "teams", "text", "title", "truncated", "url", "users", "workflowId",
  "writeCount",
  "spaceId", "boardId", "itemId", "itemGroupId", "itemCommentId", "itemFileId", "itemFieldKey", "teamId", "commentId", "groupId",
  "parentId", "repliesToId",
]);

export const MCP_ENVELOPE_VALUES: ReadonlySet<string> = new Set([
  ...[receiptStatus, mutationPhase, errorCategory, scope].flatMap((words) => Object.keys(words)),
  "comments.add", "itemFiles.update", "itemFiles.upload", "itemGroups.create", "itemGroups.update", "items.bulkUpdate", "items.create",
  "items.moveToGroup", "items.overrideSubscriptions", "items.updateFields",
  "listSpaces", "getSpace", "listBoards", "getBoard", "listItemGroups", "createItemGroup", "deleteItemGroup", "getItemGroup",
  "updateItemGroup", "archiveItemGroup", "listItems", "createItem", "deleteItem", "getItem", "listItemComments", "createItemComment",
  "deleteItemComment", "updateItemComment", "replaceCommentReactions", "updateItemFields", "updateItemField", "listItemFiles",
  "uploadItemFile", "deleteItemFile", "getItemFile", "updateItemFile", "getItemFileDownload", "moveItemToGroup", "listSubitems",
  "getSubscriptions", "overrideSubscriptions", "listTeams", "getTeam", "listUsers", "getCurrentUser",
  "executeMutationWorkflow",
  ...sdkErrorNames, "McpMutationAttemptError", "McpResponseLimitError", "UsageError", "MutationError", "DownloadError", "ZodError",
  "Error", "TypeError", "RangeError", "SyntaxError",
  ...Object.keys(uploadCode), "response-too-large", "output-limit", "materialization-limit",
  "fileName", "contentType", "fileBase64", "maxBytes", "file",
]);

export function redactEnvelopeName(text: string): string {
  return MCP_ENVELOPE_NAMES.has(text) ? text : redact(text);
}

export function redactEnvelopeValue(text: string): string {
  return MCP_ENVELOPE_VALUES.has(text) ? text : redact(text);
}

const ENVELOPE_WORDS = { keepNames: MCP_ENVELOPE_NAMES, keepValues: MCP_ENVELOPE_VALUES };

export function serializeForMcp(value: unknown): string {
  const serialized = JSON.stringify(redactRecord(value ?? null, ENVELOPE_WORDS));
  if (utf8ByteLength(serialized) > MAX_MCP_STRUCTURED_BYTES) throw new McpResponseLimitError();
  return serialized;
}

export function structuredForMcp(value: unknown): Record<string, unknown> {
  const structured = value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : { value };
  return JSON.parse(serializeForMcp(structured)) as Record<string, unknown>;
}

function boundedRaw(value: unknown, options: McpRespondOptions): Record_ {
  if (options.includeRaw !== true) return {};
  let remaining = MAX_MCP_RAW_BYTES;
  function fits(node: unknown, depth: number): boolean {
    if (remaining < 0 || depth > 128) return false;
    if (node === null || typeof node !== "object") {
      if (typeof node === "string" && node.length > remaining) return false;
      remaining -= utf8ByteLength(JSON.stringify(node ?? null));
      return remaining >= 0;
    }
    remaining -= 2;
    let first = true;
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue;
      if (!first) remaining--;
      first = false;
      if (!Array.isArray(node)) {
        if (!fits(key, depth + 1)) return false;
        remaining--;
      }
      if (!fits((node as Record_)[key], depth + 1)) return false;
    }
    return remaining >= 0;
  }
  return fits(value, 0) ? { raw: value } : { rawOmitted: true };
}

function addBoundedRaw(out: Record_, value: unknown, options: McpRespondOptions): void {
  Object.assign(out, boundedRaw(value, options));
}
