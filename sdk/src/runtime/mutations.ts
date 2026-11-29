import { PlakyError } from "./errors.js";
import { redact, redactRecord } from "./redact.js";

const MAX_MUTATION_TEXT_LENGTH = 1_024;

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
      Object.entries(receipt.targetIds).map(([key, value]) => [boundMutationText(key, 128), boundMutationText(String(value), 128, redactRecord)]),
    ),
  );
  const error = receipt.error === undefined
    ? undefined
    : Object.freeze({
      name: boundMutationText(receipt.error.name, 128),
      message: boundMutationText(receipt.error.message),
    });
  return Object.freeze({
    operation: boundMutationText(receipt.operation, 256),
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
  return Object.freeze({ name: boundMutationText(name, 128), message: boundMutationText(message) });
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
