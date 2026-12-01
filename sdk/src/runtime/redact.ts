import { redactJsonSecrets, redactSecrets } from "./internal/secrets.js";

export function redact(value: string): string {
  return redactSecrets(value);
}

/** Redacts structured data. Use it, not `redact(JSON.stringify(value))`, for data that is parsed again. */
export function redactRecord<T>(
  value: T,
  options: { keepNames?: ReadonlySet<string> | undefined; keepValues?: ReadonlySet<string> | undefined } = {},
): T {
  const json = JSON.stringify(value);
  if (json === undefined) return value;
  return redactJsonSecrets(JSON.parse(json), { names: options.keepNames, values: options.keepValues }) as T;
}
