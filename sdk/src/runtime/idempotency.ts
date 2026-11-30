import { randomUUID } from "node:crypto";
import { assertIdempotencyKey } from "./internal/validation.js";

/**
 * Creates a unique key to pass as `idempotencyKey`. The key is forwarded as the
 * `Idempotency-Key` header. On 2026-11-29 Plaky was observed not to deduplicate
 * on that header, so a key does not make a write safe to repeat and the SDK
 * never retries a write, with or without one.
 *
 * A key must be printable ASCII (U+0020 to U+007E), not blank and without
 * spaces around it. Any other key is refused with a `TypeError` before a request
 * is made.
 */
export function newIdempotencyKey(prefix = "idmp"): string {
  return `${prefix}_${randomUUID()}`;
}

export function resolveIdempotencyKey(
  params: { idempotencyKey?: string | undefined },
  options: { idempotencyKey?: string | undefined } | undefined,
  prefix: string,
): string {
  const key = params.idempotencyKey ?? options?.idempotencyKey ?? newIdempotencyKey(prefix);
  assertIdempotencyKey(key);
  return key;
}

export function resolveExplicitIdempotencyKey(
  params: { idempotencyKey?: string | undefined },
  options: { idempotencyKey?: string | undefined } | undefined,
): string | undefined {
  const key = params.idempotencyKey ?? options?.idempotencyKey;
  if (key !== undefined) assertIdempotencyKey(key);
  return key;
}
