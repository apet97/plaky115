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
 *
 * `keepNames` and `keepValues` list constants the caller writes itself, such
 * as the property names and enum values of its own result envelope. A
 * property name that is exactly in `keepNames`, or a string value that is
 * exactly in `keepValues`, is left as it is, so a key that happens to equal
 * such a word cannot rename a field every result has. Never list anything
 * that comes from input or from a response.
 */
export function redactRecord<T>(
  value: T,
  options: { keepNames?: ReadonlySet<string> | undefined; keepValues?: ReadonlySet<string> | undefined } = {},
): T {
  const json = JSON.stringify(value);
  if (json === undefined) return value;
  return redactJsonSecrets(JSON.parse(json), { names: options.keepNames, values: options.keepValues }) as T;
}
