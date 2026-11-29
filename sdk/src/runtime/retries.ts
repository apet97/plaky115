import { PlakyApiError } from "./errors.js";
import { requestFailures } from "./internal/fetcher.js";
import { PlakyPartialMutationError } from "./mutations.js";
import { isRetryStatus } from "./internal/retry-policy.js";

export type RetryOptions = {
  kind: "read";
  maxRetries: number;
  baseDelayMs?: number | undefined;
  isRetryable?: ((err: unknown) => boolean) | undefined;
};

export function withRetries<T>(fn: () => Promise<T>, opts?: RetryOptions): Promise<T>;
export function withRetries<T>(fn: () => Promise<T>, opts: Omit<RetryOptions, "kind">): Promise<T>;
export async function withRetries<T>(
  fn: () => Promise<T>,
  opts: RetryOptions | Omit<RetryOptions, "kind"> = { maxRetries: 2 },
): Promise<T> {
  if ("kind" in opts && opts.kind !== "read") throw new Error("withRetries only supports kind=read");
  const explicitRead = "kind" in opts && opts.kind === "read";
  const base = opts.baseDelayMs ?? 250;
  assertRetryValue(opts.maxRetries, "maxRetries", true);
  assertRetryValue(base, "baseDelayMs", false);
  const isRetryable = opts.isRetryable ?? defaultRetryable;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PlakyPartialMutationError) throw err;
      const object = typeof err === "object" && err !== null ? err : undefined;
      const failure = object && requestFailures.get(object);
      const method = object && "method" in object ? object.method : undefined;
      if ((failure && failure.method !== "GET") || (method !== undefined && method !== "GET")) throw err;
      if (!failure && method === undefined && !explicitRead) throw err;
      const status = failure?.status ?? (object && "status" in object && typeof object.status === "number" ? object.status : undefined);
      if (status !== undefined && !isRetryStatus(status)) throw err;
      if (attempt >= opts.maxRetries || !isRetryable(err)) throw err;
      const retryAfter = err instanceof PlakyApiError ? err.retryAfterMs : undefined;
      const wait = retryAfter !== undefined && Number.isFinite(retryAfter) && retryAfter >= 0
        ? Math.min(60_000, retryAfter)
        : Math.min(60_000, base * 2 ** attempt + Math.random() * 100);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

function assertRetryValue(value: number, name: string, integer: boolean): void {
  if (!Number.isFinite(value) || value < 0 || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be a finite non-negative${integer ? " integer" : " number"}`);
  }
}

function defaultRetryable(err: unknown): boolean {
  return err instanceof PlakyApiError && isRetryStatus(err.status);
}
