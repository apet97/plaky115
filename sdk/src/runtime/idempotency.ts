import { randomUUID } from "node:crypto";
import { assertIdempotencyKey } from "./internal/validation.js";

/** Creates an `idempotencyKey`. It does not make a write safe to repeat: Plaky was observed not to deduplicate on it. */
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
