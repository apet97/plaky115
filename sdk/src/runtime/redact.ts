import { redactJsonSecrets, redactSecrets } from "./internal/secrets.js";

/** Redacts plain text such as a message, a stack or a header value. */
export function redact(value: string): string {
  return redactSecrets(value);
}

/**
 * Returns a redacted JSON clone of structured data. Use this, never
 * `redact(JSON.stringify(value))`, for anything that is parsed again: strings
 * and property names are redacted, and numbers, booleans, null and decimal ID
 * strings keep their value unless one equals a configured key exactly, in
 * which case that leaf becomes the marker string.
 */
export function redactRecord<T>(value: T): T {
  const json = JSON.stringify(value);
  if (json === undefined) return value;
  return redactJsonSecrets(JSON.parse(json)) as T;
}
