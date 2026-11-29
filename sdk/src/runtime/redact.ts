import { redactSecrets } from "./internal/secrets.js";

export function redact(value: string): string {
  return redactSecrets(value);
}

export function redactRecord<T>(value: T): T {
  const json = JSON.stringify(value);
  if (json === undefined) return value;
  return JSON.parse(redact(json)) as T;
}
