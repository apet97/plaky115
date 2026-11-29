import {
  PlakyAbortError, PlakyApiError, PlakyDecodeError, PlakyResponseTooLargeError, PlakyResponseContractError, redact, redactRecord,
  type PlakyClient, type PlakyRequestOptions, type MutationErrorSummary, type MutationPhase,
  type MutationReceipt, type MutationReceiptStatus,
} from "plaky115";
import { redactEnvelopeName, redactEnvelopeValue } from "./compaction.js";
import { int64Id } from "./ids.js";

const MAX_ATTEMPT_TEXT_LENGTH = 1_024;

export type McpAttemptSnapshot = Readonly<{
  attempted: boolean;
  mayHaveCommitted: boolean;
  phase: MutationPhase;
  receipts: readonly MutationReceipt[];
}>;

export type MutationCall<T> = {
  operation: string;
  targetIds: Readonly<Record<string, string>>;
  run: (options: PlakyRequestOptions) => Promise<T>;
  index?: number;
  createdIdKey?: string;
};

export type McpMutationAttempt = {
  readonly requestOptions: PlakyRequestOptions;
  mutate<T>(call: MutationCall<T>): Promise<T>;
  record(receipts: readonly MutationReceipt[]): void;
  snapshot(): McpAttemptSnapshot;
};

export class McpMutationAttemptError extends Error {
  readonly receipts: readonly MutationReceipt[];

  constructor(message: string, receipts: readonly MutationReceipt[], options?: { cause?: unknown }) {
    super(boundText(message));
    this.name = "McpMutationAttemptError";
    this.receipts = freezeReceipts(receipts);
    if (options?.cause !== undefined) {
      Object.defineProperty(this, "cause", {
        configurable: true,
        enumerable: false,
        value: options.cause,
        writable: true,
      });
    }
  }
}

export function createMutationAttempt(client: PlakyClient, signal: AbortSignal): McpMutationAttempt {
  let receipts: readonly MutationReceipt[] = Object.freeze([]);

  const readOptions = client.requestOptions({ signal });
  let requestOptions = readOptions;

  return {
    get requestOptions() { return requestOptions; },
    async mutate<T>(call: MutationCall<T>): Promise<T> {
      const index = call.index ?? 0;
      const record = (receipt: MutationReceipt) => {
        const next = [...receipts];
        next[index] = receipt;
        receipts = Object.freeze(next);
      };
      let dispatched = false;
      const onBeforeDispatch = () => {
        if (signal.aborted) throw new PlakyAbortError();
        if (dispatched) return;
        dispatched = true;
        record(makeReceipt(call.operation, index, "request-started", "request", true, true, call.targetIds));
      };

      try {
        if (signal.aborted) throw new PlakyAbortError();
        requestOptions = client.requestOptions({ signal, onBeforeDispatch });
        const result = await call.run(requestOptions);
        let targetIds = call.targetIds;
        if (call.createdIdKey !== undefined) {
          const id = result && typeof result === "object" && "id" in result ? result.id : undefined;
          const parsed = int64Id.safeParse(id);
          if (!parsed.success) throw new PlakyResponseContractError(call.operation, "/id");
          targetIds = { ...targetIds, [call.createdIdKey]: parsed.data };
        }
        record(makeReceipt(call.operation, index, "completed", "completed", true, false, targetIds));
        return result;
      } catch (error) {
        const status = error instanceof PlakyApiError || error instanceof PlakyDecodeError || error instanceof PlakyResponseTooLargeError
          ? error.status : undefined;
        const rejected = status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
        const ambiguous = dispatched && !rejected;
        record(makeReceipt(call.operation, index, ambiguous ? "ambiguous" : "failed",
          dispatched ? "response" : "preflight", dispatched, ambiguous, call.targetIds, mutationErrorSummary(error)));
        if (ambiguous && call.createdIdKey && error instanceof PlakyResponseContractError && error.pointer === "/id") {
          throw new McpMutationAttemptError("Mutation response did not include a canonical created ID.", receipts, { cause: error });
        }
        throw error;
      } finally {
        requestOptions = readOptions;
      }
    },

    record(nextReceipts: readonly MutationReceipt[]): void {
      receipts = freezeReceipts(nextReceipts);
    },

    snapshot(): McpAttemptSnapshot {
      const attempted = receipts.some((receipt) => receipt.attempted);
      const mayHaveCommitted = receipts.some((receipt) => receipt.mayHaveCommitted);
      const phase = aggregatePhase(receipts);
      return Object.freeze({ attempted, mayHaveCommitted, phase, receipts });
    },
  };
}

function makeReceipt(
  operation: string,
  index: number,
  status: MutationReceiptStatus,
  phase: MutationPhase,
  attempted: boolean,
  mayHaveCommitted: boolean,
  targetIds: Readonly<Record<string, string>>,
  error?: MutationErrorSummary,
): MutationReceipt {
  return freezeReceipt({
    operation,
    index,
    status,
    attempted,
    mayHaveCommitted,
    phase,
    targetIds,
    ...(error === undefined ? {} : { error }),
  });
}

function freezeReceipts(receipts: readonly MutationReceipt[]): readonly MutationReceipt[] {
  return Object.freeze(receipts.map(freezeReceipt));
}

function freezeReceipt(receipt: MutationReceipt): MutationReceipt {
  const targetIds = Object.freeze(
    Object.fromEntries(
      Object.entries(receipt.targetIds).map(([key, value]) => [boundText(key, 128, redactEnvelopeName), boundText(String(value), 128, redactRecord)]),
    ),
  );
  const error = receipt.error === undefined
    ? undefined
    : Object.freeze({
      name: boundText(receipt.error.name, 128, redactEnvelopeValue),
      message: boundText(receipt.error.message),
    });
  return Object.freeze({
    operation: boundText(receipt.operation, 256, redactEnvelopeValue),
    index: receipt.index,
    status: receipt.status,
    attempted: receipt.attempted,
    mayHaveCommitted: receipt.mayHaveCommitted,
    phase: receipt.phase,
    targetIds,
    ...(error === undefined ? {} : { error }),
  });
}

function mutationErrorSummary(error: unknown): MutationErrorSummary {
  const name = error instanceof Error && error.name.length > 0 ? error.name : "Error";
  const message = error instanceof Error && error.message.length > 0 ? error.message : "Mutation failed.";
  return Object.freeze({ name: boundText(name, 128, redactEnvelopeValue), message: boundText(message) });
}

function aggregatePhase(receipts: readonly MutationReceipt[]): MutationPhase {
  const failure = receipts.find(receipt => receipt.status === "ambiguous" || receipt.status === "failed");
  if (failure) return failure.phase;
  if (receipts.some((receipt) => receipt.status === "request-started")) return "request";
  if (receipts.some((receipt) => receipt.status === "completed")) return "completed";
  return "preflight";
}

// A target ID is redacted as one token (redactRecord), so an ID that merely
// contains the digits of a configured key stays exact. An operation, the name
// of a target ID and an error name are left as they are when they are a word
// the server writes itself. Other text is redacted wherever the key occurs.
function boundText(value: string, limit = MAX_ATTEMPT_TEXT_LENGTH, redactText: (text: string) => string = redact): string {
  const redacted = redactText(value);
  let safe = "";
  for (let index = 0; index < Math.min(redacted.length, limit); index++) {
    const character = redacted[index]!;
    const code = redacted.charCodeAt(index);
    safe += code < 0x20 || code === 0x7f ? " " : character;
  }
  return redacted.length <= limit ? safe : `${safe.slice(0, limit - 1)}…`;
}
