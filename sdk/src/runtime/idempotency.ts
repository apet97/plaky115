import { randomUUID } from "node:crypto";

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
