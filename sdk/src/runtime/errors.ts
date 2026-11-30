import { redact, redactRecord } from "./redact.js";

const MAX_PRESENTATION_MESSAGE_LENGTH = 1_024;
const MAX_CAUSE_DEPTH = 8;

export class PlakyError extends Error {
  override readonly name: string;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = new.target.name;
    if (options?.cause !== undefined) {
      Object.defineProperty(this, "cause", {
        configurable: true,
        enumerable: false,
        value: redactCause(options.cause, 0),
        writable: true,
      });
    }
  }
}

// A cause is foreign: a fetch implementation or parser may quote a credential
// in its text or carry the request on a property. A cause is kept as the same
// object only when redaction changes none of its message, stack and nested
// causes and its own enumerable properties are primitives redaction does not
// change. Otherwise it is replaced by a copy with the same prototype that
// carries only the redacted name, message, stack, code and cause. A chain is
// cut after MAX_CAUSE_DEPTH nested causes.
function redactCause(cause: unknown, depth: number): unknown {
  if (typeof cause === "string") return redact(cause);
  if (!(cause instanceof Error) || cause instanceof PlakyError) return cause;

  const message = redact(cause.message);
  const stack = cause.stack === undefined ? undefined : redact(cause.stack);
  const nested = depth < MAX_CAUSE_DEPTH ? redactCause(cause.cause, depth + 1) : undefined;
  if (message === cause.message && stack === cause.stack && nested === cause.cause && !carriesUncheckedValue(cause, depth)) return cause;

  const safe: Error & { code?: unknown } = new Error(message, nested === undefined ? undefined : { cause: nested });
  Object.setPrototypeOf(safe, Object.getPrototypeOf(cause) as object);
  if (Object.hasOwn(cause, "name")) Object.defineProperty(safe, "name", { configurable: true, value: redact(cause.name), writable: true });
  if (stack === undefined) delete safe.stack;
  else safe.stack = stack;
  const code = (cause as { code?: unknown }).code;
  if (typeof code === "string") safe.code = redact(code);
  else if (typeof code === "number") safe.code = code;
  return safe;
}

function carriesUncheckedValue(error: Error, depth: number): boolean {
  for (const [key, value] of Object.entries(error)) {
    if (key === "cause") continue;
    if (typeof value === "string" ? redact(value) !== value : typeof value === "function" || (typeof value === "object" && value !== null)) return true;
  }
  const errors = (error as { errors?: unknown }).errors;
  return Array.isArray(errors) && (depth >= MAX_CAUSE_DEPTH || errors.some((entry) => redactCause(entry, depth + 1) !== entry));
}

export class PlakyConnectionError extends PlakyError {}

export class PlakyTimeoutError extends PlakyError {
  constructor(message = "Request timed out.", options?: { cause?: unknown }) {
    super(message, options);
  }
}

export class PlakyAbortError extends PlakyError {
  constructor(message = "Request was aborted.", options?: { cause?: unknown }) {
    super(message, options);
  }
}

export class PlakyReadOnlyError extends PlakyError {}

export class PlakyUnexpectedStatusError extends PlakyError {
  readonly requestId?: string;

  constructor(readonly status: number, readonly method: string, requestId?: string) {
    super(`Unexpected HTTP ${status} for ${method}. The write outcome is unconfirmed.`);
    if (requestId !== undefined) this.requestId = presentationText(requestId);
  }
}

export class PlakyDecodeError extends PlakyError {
  readonly method?: string;
  readonly status?: number;
  readonly requestId?: string;

  constructor(message: string, options?: { cause?: unknown; method?: string; status?: number; requestId?: string }) {
    super(message, options);
    if (options?.status !== undefined) this.status = options.status;
    if (options?.method !== undefined) this.method = options.method;
    if (options?.requestId !== undefined) this.requestId = presentationText(options.requestId);
  }
}

export class PlakyResponseContractError extends PlakyDecodeError {
  readonly operationId: string;
  readonly pointer: string;

  constructor(operationId: string, pointer: string, options?: { cause?: unknown; method?: string; status?: number; requestId?: string }) {
    super(`Invalid ${operationId} response at ${pointer}.`, options);
    this.operationId = operationId;
    this.pointer = pointer;
  }
}

export class PlakyResponseTooLargeError extends PlakyError {
  constructor(readonly limit: number, readonly status?: number) {
    super(`Plaky API response exceeds the ${limit}-byte buffer limit.`);
  }
}

/**
 * The error body shape a `NormalizedProblem` was read from.
 *
 * - `domain`: `{ errorCode, errorLabel, message, status }`, Plaky's usual error
 *   body (for example 404 `ITEM_NOT_FOUND`). `code`, `label` and `message` are set.
 * - `validation`: `{ errorCode, errorLabel, violations }`. `violations` lists the
 *   rejected fields and `message` falls back to the label.
 * - `rfc7807`: problem details with `detail`, `title`, `instance` or `type`.
 * - `legacy`: only a `message` or an `error` member.
 * - `unknown`: an empty body, a non-JSON body or an object with none of the above.
 */
export type NormalizedProblemFamily = "domain" | "validation" | "legacy" | "rfc7807" | "unknown";

export type NormalizedProblem = {
  readonly family: NormalizedProblemFamily;
  readonly status: number;
  readonly message: string;
  readonly code?: string | number;
  readonly label?: string;
  readonly title?: string;
  readonly detail?: string;
  readonly instance?: string;
  readonly type?: string;
  readonly violations?: readonly unknown[];
};

export type PlakyProblem = NormalizedProblem;

// The names the SDK itself gives a problem, and the one name documented inside a violation. A configured key that
// equals one is not a secret there, and replacing it would hide which field the API rejected. Every value is
// still redacted.
const PROBLEM_NAMES: ReadonlySet<string> = new Set<string>([
  ...Object.keys({
    family: true, status: true, message: true, code: true, label: true, title: true, detail: true, instance: true,
    type: true, violations: true,
  } satisfies Record<keyof NormalizedProblem, true>),
  "fieldName",
]);

export type ApiErrorInput = {
  cause?: unknown;
  status: number;
  method: string;
  url: string;
  headers: Headers;
  body?: unknown;
  problem?: NormalizedProblem | undefined;
  requestId?: string | undefined;
  retryAfterMs?: number | undefined;
};

export class PlakyApiError extends PlakyError {
  readonly status: number;
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body?: unknown;
  readonly problem?: NormalizedProblem;
  readonly requestId?: string;
  readonly code?: string | number;
  readonly retryAfterMs?: number;

  constructor(message: string, input: ApiErrorInput) {
    super(presentationText(message), input);
    this.status = input.status;
    this.method = input.method;
    this.url = redact(input.url);
    this.headers = input.headers;
    Object.defineProperty(this, "body", { value: input.body, enumerable: false });
    Object.defineProperty(this, "headers", { enumerable: false });
    if (input.problem !== undefined) {
      this.problem = { ...redactRecord(input.problem, { keepNames: PROBLEM_NAMES }), family: input.problem.family };
    }
    if (input.requestId !== undefined) this.requestId = presentationText(input.requestId);
    if (input.retryAfterMs !== undefined) this.retryAfterMs = input.retryAfterMs;

    const code = readErrorCode(input.body);
    if (code !== undefined) this.code = typeof code === "string" ? presentationText(code) : code;
  }

  toJSON() {
    return {
      name: presentationText(this.name),
      message: presentationText(this.message),
      method: presentationText(this.method),
      status: this.status,
      code: this.code,
      requestId: this.requestId,
      retryAfterMs: this.retryAfterMs,
    };
  }

  [Symbol.for("nodejs.util.inspect.custom")]() {
    return this.toJSON();
  }
}

export class PlakyAuthError extends PlakyApiError {}
export class PlakyPermissionError extends PlakyApiError {}
export class PlakyNotFoundError extends PlakyApiError {}
export class PlakyConflictError extends PlakyApiError {}
export class PlakyValidationError extends PlakyApiError {}
export class PlakyUnprocessableEntityError extends PlakyApiError {}
export class PlakyRateLimitError extends PlakyApiError {}
export class PlakyServerError extends PlakyApiError {}

export class PlakyAmbiguousMatchError extends PlakyError {
  readonly candidates: readonly unknown[];
  readonly candidateCount: number;

  constructor(message: string, candidates: readonly unknown[]) {
    super(message);
    this.candidates = Object.freeze([...candidates]);
    this.candidateCount = this.candidates.length;
    Object.defineProperty(this, "candidates", { enumerable: false });
  }
}

export function classify(input: ApiErrorInput): PlakyApiError {
  const problem = input.problem ?? normalizeProblem(input.body, input.status);
  const message = presentationText(problem.message);
  const errorInput = { ...input, problem };

  if (input.status === 401) return new PlakyAuthError(message, errorInput);
  if (input.status === 403) return new PlakyPermissionError(message, errorInput);
  if (input.status === 404) return new PlakyNotFoundError(message, errorInput);
  if (input.status === 409) return new PlakyConflictError(message, errorInput);
  if (input.status === 400) return new PlakyValidationError(message, errorInput);
  if (input.status === 422) return new PlakyUnprocessableEntityError(message, errorInput);
  if (input.status === 429) return new PlakyRateLimitError(message, errorInput);
  if (input.status >= 500 && input.status <= 599) return new PlakyServerError(message, errorInput);

  return new PlakyApiError(message, errorInput);
}

export function normalizeProblem(body: unknown, status: number): NormalizedProblem {
  if (typeof body === "string") {
    return { family: "unknown", status, message: presentationText(body) };
  }

  const value = asRecord(body);
  const nested = asRecord(value?.["error"]);
  const detail = stringValue(value?.["detail"]);
  const topMessage = stringValue(value?.["message"]);
  const nestedMessage = stringValue(nested?.["message"]) ?? (typeof value?.["error"] === "string" ? value["error"] : undefined);
  const title = stringValue(value?.["title"]);
  const label = stringValue(value?.["errorLabel"]);
  const code = readErrorCode(body);
  const instance = stringValue(value?.["instance"]);
  const type = stringValue(value?.["type"]);
  const violations = Array.isArray(value?.["violations"]) ? value["violations"].slice(0, 100) : undefined;
  const message = detail ?? topMessage ?? nestedMessage ?? title ?? label ?? `HTTP ${status}`;
  const problem: NormalizedProblem = {
    family: problemFamily(value),
    status,
    message: presentationText(message),
    ...(code !== undefined ? { code: typeof code === "string" ? presentationText(code) : code } : {}),
    ...(label !== undefined ? { label: presentationText(label) } : {}),
    ...(title !== undefined ? { title: presentationText(title) } : {}),
    ...(detail !== undefined ? { detail: presentationText(detail) } : {}),
    ...(instance !== undefined ? { instance: presentationText(instance) } : {}),
    ...(type !== undefined ? { type: presentationText(type) } : {}),
    ...(violations !== undefined ? { violations: redactRecord(violations, { keepNames: PROBLEM_NAMES }) } : {}),
  };
  return problem;
}

function problemFamily(value: Record<string, unknown> | undefined): NormalizedProblemFamily {
  if (!value) return "unknown";
  if (hasAny(value, "detail", "title", "type", "instance")) return "rfc7807";
  if (hasAny(value, "violations")) return "validation";
  if (hasAny(value, "errorCode", "errorLabel")) return "domain";
  if (hasAny(value, "message", "error")) return "legacy";
  return "unknown";
}

function readErrorCode(body: unknown): string | number | undefined {
  if (!body || typeof body !== "object") return undefined;

  const value = body as {
    code?: unknown;
    errorCode?: unknown;
    error?: {
      code?: unknown;
    };
  };

  if (typeof value.errorCode === "string" || typeof value.errorCode === "number") return value.errorCode;
  if (typeof value.error?.code === "string" || typeof value.error?.code === "number") return value.error.code;
  if (typeof value.code === "string" || typeof value.code === "number") return value.code;

  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function hasAny(value: Record<string, unknown>, ...keys: string[]): boolean {
  return keys.some((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function presentationText(value: string): string {
  const safe = redact(value);
  return safe.length <= MAX_PRESENTATION_MESSAGE_LENGTH
    ? safe
    : `${safe.slice(0, MAX_PRESENTATION_MESSAGE_LENGTH - 1)}…`;
}
