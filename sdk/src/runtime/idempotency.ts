import { randomUUID } from "node:crypto";

/**
 * Creates a unique key to pass as `idempotencyKey`. The key is forwarded as the
 * `Idempotency-Key` header. On 2026-11-29 Plaky was observed not to deduplicate
 * on that header, so a key does not make a write safe to repeat and the SDK
 * never retries a write, with or without one.
 */
export function newIdempotencyKey(prefix = "idmp"): string {
  return `${prefix}_${randomUUID()}`;
}

export function resolveIdempotencyKey(
  params: { idempotencyKey?: string | undefined },
  options: { idempotencyKey?: string | undefined } | undefined,
  prefix: string,
): string {
  return params.idempotencyKey ?? options?.idempotencyKey ?? newIdempotencyKey(prefix);
}

export function resolveExplicitIdempotencyKey(
  params: { idempotencyKey?: string | undefined },
  options: { idempotencyKey?: string | undefined } | undefined,
): string | undefined {
  return params.idempotencyKey ?? options?.idempotencyKey;
}
