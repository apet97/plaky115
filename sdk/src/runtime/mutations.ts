import { PlakyError } from "./errors.js";
import { redact, redactRecord } from "./redact.js";

const MAX_MUTATION_TEXT_LENGTH = 1_024;

// Words the SDK itself writes in a receipt: the operation, the property names
// of its target IDs and the name of the error class. One of them, exactly, in
// its own position is a constant and says nothing about a configured key that
// happens to equal it, so it is left as it is. A target ID's value, a message
// and any other text are searched for the key as before.
const OPERATIONS: ReadonlySet<string> = new Set([
  "listSpaces", "getSpace", "listBoards", "getBoard", "listItemGroups", "createItemGroup", "deleteItemGroup", "getItemGroup",
  "updateItemGroup", "archiveItemGroup", "listItems", "createItem", "deleteItem", "getItem", "listItemComments", "createItemComment",
  "deleteItemComment", "updateItemComment", "replaceCommentReactions", "updateItemFields", "updateItemField", "listItemFiles",
  "uploadItemFile", "deleteItemFile", "getItemFile", "updateItemFile", "getItemFileDownload", "moveItemToGroup", "listSubitems",
  "getSubscriptions", "overrideSubscriptions", "listTeams", "getTeam", "listUsers", "getCurrentUser",
  "items.updateFields",
]);
const TARGET_ID_NAMES: ReadonlySet<string> = new Set([
  "spaceId", "boardId", "itemId", "itemGroupId", "itemCommentId", "itemFileId", "itemFieldKey", "teamId", "commentId", "groupId",
  "parentId", "repliesToId",
]);
const ERROR_NAMES: ReadonlySet<string> = new Set([
  "PlakyError", "PlakyApiError", "PlakyValidationError", "PlakyAuthError", "PlakyPermissionError", "PlakyNotFoundError",
  "PlakyConflictError", "PlakyUnprocessableEntityError", "PlakyRateLimitError", "PlakyServerError", "PlakyUnexpectedStatusError",
  "PlakyTimeoutError", "PlakyConnectionError", "PlakyAbortError", "PlakyDecodeError", "PlakyReadOnlyError",
  "PlakyResponseContractError", "PlakyResponseTooLargeError", "PlakyPartialMutationError", "PlakyAmbiguousMatchError",
  "PlakyCsvSchemaChangeError", "PlakyOutputLimitError", "PlakyMaterializationLimitError", "UploadValidationError",
  "Error", "TypeError", "RangeError", "SyntaxError",
]);

function keeping(words: ReadonlySet<string>): (text: string) => string {
  return (text) => (words.has(text) ? text : redact(text));
}

export type MutationReceiptStatus = "planned" | "request-started" | "completed" | "failed" | "ambiguous";
export type MutationPhase = "preflight" | "request" | "response" | "completed";

export type MutationErrorSummary = Readonly<{
  name: string;
  message: string;
}>;

export type MutationReceipt = Readonly<{
  operation: string;
  index: number;
  status: MutationReceiptStatus;
  attempted: boolean;
  mayHaveCommitted: boolean;
  phase: MutationPhase;
  targetIds: Readonly<Record<string, string>>;
  error?: MutationErrorSummary;
}>;

export class PlakyPartialMutationError extends PlakyError {
  readonly receipts: readonly MutationReceipt[];
  readonly failedIndex?: number;

  constructor(
    message: string,
    receipts: readonly MutationReceipt[],
    options?: { cause?: unknown; failedIndex?: number },
  ) {
    super(boundMutationText(message), options);
    this.receipts = freezeMutationReceipts(receipts);
    if (options?.failedIndex !== undefined) this.failedIndex = options.failedIndex;
  }
}

export function freezeMutationReceipt(receipt: MutationReceipt): MutationReceipt {
  const targetIds = Object.freeze(
    Object.fromEntries(
      Object.entries(receipt.targetIds).map(([key, value]) => [boundMutationText(key, 128, keeping(TARGET_ID_NAMES)), boundMutationText(String(value), 128, redactRecord)]),
    ),
  );
  const error = receipt.error === undefined
    ? undefined
    : Object.freeze({
      name: boundMutationText(receipt.error.name, 128, keeping(ERROR_NAMES)),
      message: boundMutationText(receipt.error.message),
    });
  return Object.freeze({
    operation: boundMutationText(receipt.operation, 256, keeping(OPERATIONS)),
    index: receipt.index,
    status: receipt.status,
    attempted: receipt.attempted,
    mayHaveCommitted: receipt.mayHaveCommitted,
    phase: receipt.phase,
    targetIds,
    ...(error === undefined ? {} : { error }),
  });
}

export function freezeMutationReceipts(receipts: readonly MutationReceipt[]): readonly MutationReceipt[] {
  return Object.freeze(receipts.map(freezeMutationReceipt));
}

export function mutationErrorSummary(error: unknown): MutationErrorSummary {
  const name = error instanceof Error && error.name.length > 0 ? error.name : "Error";
  const message = error instanceof Error && error.message.length > 0 ? error.message : "Mutation failed.";
  return Object.freeze({ name: boundMutationText(name, 128, keeping(ERROR_NAMES)), message: boundMutationText(message) });
}

// A target ID is redacted as one token (redactRecord), so an ID that merely
// contains the digits of a configured key stays exact. Other text is redacted
// wherever the key occurs.
function boundMutationText(value: string, limit = MAX_MUTATION_TEXT_LENGTH, redactText: (text: string) => string = redact): string {
  const redacted = redactText(value);
  let safe = "";
  for (let index = 0; index < redacted.length; index++) {
    const character = redacted[index]!;
    const code = redacted.charCodeAt(index);
    safe += code < 0x20 || code === 0x7f ? " " : character;
  }
  return safe.length <= limit ? safe : `${safe.slice(0, limit - 1)}…`;
}
