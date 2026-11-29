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

export function compactItem(value: unknown, options: McpRespondOptions = {}): Record_ {
  const item = asRecord(value);
  const out: Record_ = {};
  copyIfPresent(item, out, "id");
  copyIfPresent(item, out, "title");
  copyIfPresent(item, out, "group");
  copyIfPresent(item, out, "archived");
  copyIfPresent(item, out, "deleted");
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

export function compactComment(value: unknown, options: McpRespondOptions = {}): Record_ {
  const c = asRecord(value);
  const out: Record_ = {};
  copyIfPresent(c, out, "id");


  copyIfPresent(c, out, "content");
  copyIfPresent(c, out, "text");
  copyIfPresent(c, out, "createdAt");
  copyIfPresent(c, out, "createdBy");
  copyIfPresent(c, out, "author");
  addBoundedRaw(out, value, options);
  return out;
}

export function compactItemGroup(value: unknown, options: McpRespondOptions = {}): Record_ {
  const group = asRecord(value);
  const out: Record_ = {};
  for (const key of ["id", "title", "color", "ranking"]) copyIfPresent(group, out, key);
  addBoundedRaw(out, value, options);
  return out;
}

export function compactItemFile(value: unknown, options: McpRespondOptions = {}): Record_ {
  const file = asRecord(value);
  const out: Record_ = {};
  for (const key of ["id", "name", "description", "size", "extension", "fileType", "uploadedBy", "createdAt"]) {
    copyIfPresent(file, out, key);
  }
  addBoundedRaw(out, value, options);
  return out;
}

export function compactDownloadLink(value: unknown, options: McpRespondOptions = {}): Record_ {
  const link = asRecord(value);
  const out: Record_ = {};
  copyIfPresent(link, out, "url");
  copyIfPresent(link, out, "expiresInSeconds");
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
  if (kind === "item") return compactItem(value, options);
  if (kind === "board") return compactBoard(value, options);
  if (kind === "space") return compactSpace(value, options);
  if (kind === "comment") return compactComment(value, options);
  if (kind === "itemGroup") return compactItemGroup(value, options);
  if (kind === "itemFile") return compactItemFile(value, options);
  if (kind === "downloadLink") return compactDownloadLink(value, options);
  return value;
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

// The words the server itself writes in a result: the property names and enum
// values of its envelope. A configured key that equals one of them, or occurs
// inside one, would otherwise rename `receipts` or replace a receipt's
// `status`, and the outcome of a completed write could not be read. A string
// that is exactly one of these words in its own position is the server's
// constant and says nothing about the key, so it is left as it is. Everything
// else is redacted as before: free text, an ID equal to the key, and a listed
// word in the other position.
//
// The same holds for what the server writes inside a receipt and an error from
// its own code: an operation ID, the property name of a target ID, the name of
// an error class, and the code and path of its own refusals. What the caller
// or the API supplies is never listed: a target ID's value, a message, an API
// error code and an unknown workflow ID are searched for the key as before.
//
// The compiler holds the receipt and error words to their types: a new field
// or enum value fails the build until it is listed. test/redaction.test.mjs
// holds the rest to every tool's output schema, the operation metadata and
// the error classes.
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
// An error the SDK throws is named after its class.
const sdkErrorNames = Object.values(sdk).flatMap((member) =>
  typeof member === "function" && member.prototype instanceof Error ? [member.name] : []);

export const MCP_ENVELOPE_NAMES: ReadonlySet<string> = new Set([
  ...[errorEnvelope, toolError, violation, receipt, errorSummary].flatMap((words) => Object.keys(words)),
  // Declared by a tool output schema, or written beside the receipts by a mutation workflow.
  "boards", "complete", "continuation", "data", "destructive", "dryRun", "expiresInSeconds", "fields", "groups", "hasMore", "hits",
  "id", "input", "kind", "matched", "members", "nextPage", "note", "ok", "page", "preview", "raw", "rawOmitted", "reactions",
  "replies", "requiredScopes", "result", "scanned", "score", "teams", "text", "title", "truncated", "url", "users", "workflowId",
  "writeCount",
  // The property names of target IDs: the path parameters and body ID properties of an operation, and the ID a create returns.
  "spaceId", "boardId", "itemId", "itemGroupId", "itemCommentId", "itemFileId", "itemFieldKey", "teamId", "commentId", "groupId",
  "parentId", "repliesToId",
]);

export const MCP_ENVELOPE_VALUES: ReadonlySet<string> = new Set([
  ...[receiptStatus, mutationPhase, errorCategory, scope].flatMap((words) => Object.keys(words)),
  // The mutation workflow IDs a plan echoes.
  "comments.add", "itemFiles.update", "itemFiles.upload", "itemGroups.create", "itemGroups.update", "items.bulkUpdate", "items.create",
  "items.moveToGroup", "items.overrideSubscriptions", "items.updateFields",
  // The 35 operation IDs, and the name a refused workflow call is recorded under.
  "listSpaces", "getSpace", "listBoards", "getBoard", "listItemGroups", "createItemGroup", "deleteItemGroup", "getItemGroup",
  "updateItemGroup", "archiveItemGroup", "listItems", "createItem", "deleteItem", "getItem", "listItemComments", "createItemComment",
  "deleteItemComment", "updateItemComment", "replaceCommentReactions", "updateItemFields", "updateItemField", "listItemFiles",
  "uploadItemFile", "deleteItemFile", "getItemFile", "updateItemFile", "getItemFileDownload", "moveItemToGroup", "listSubitems",
  "getSubscriptions", "overrideSubscriptions", "listTeams", "getTeam", "listUsers", "getCurrentUser",
  "executeMutationWorkflow",
  // Error names: the SDK's classes, the server's own, and the built-in ones a refusal carries.
  ...sdkErrorNames, "McpMutationAttemptError", "McpResponseLimitError", "UsageError", "MutationError", "DownloadError", "ZodError",
  "Error", "TypeError", "RangeError", "SyntaxError",
  // The codes and paths of refusals made here or in the SDK, never by the API.
  ...Object.keys(uploadCode), "response-too-large", "output-limit", "materialization-limit",
  "fileName", "contentType", "fileBase64", "maxBytes", "file",
]);

// For one string in a position where the server usually writes a word of its
// own: that word is left as it is, and any other text is searched for the key.
export function redactEnvelopeName(text: string): string {
  return MCP_ENVELOPE_NAMES.has(text) ? text : redact(text);
}

export function redactEnvelopeValue(text: string): string {
  return MCP_ENVELOPE_VALUES.has(text) ? text : redact(text);
}

const ENVELOPE_WORDS = { keepNames: MCP_ENVELOPE_NAMES, keepValues: MCP_ENVELOPE_VALUES };

// The value is redacted as decoded data and serialized afterwards. Redacting
// the serialized text instead lets a configured key match inside a number or
// across JSON syntax, which corrupts the result of a write that completed.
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
