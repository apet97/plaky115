const PLAKY_API_KEY_PATTERN = /plk_[A-Za-z0-9_-]+/g;
const PLAKY_API_KEY_REDACTION_MARKER = "[REDACTED_PLAKY_API_KEY]";

// A shorter value is too likely to be ordinary text, so it is never remembered.
const MIN_REMEMBERED_KEY_LENGTH = 8;
const MAX_REMEMBERED_KEYS = 64;

// Configured keys the pattern does not cover in full, least recently used
// first. Nothing exports this set or a way to read it.
const rememberedKeys = new Set<string>();
let rememberedForms: readonly string[] | undefined;

export function rememberApiKey(apiKey: string): void {
  const key = apiKey.trim();
  if (key.length < MIN_REMEMBERED_KEY_LENGTH || PLAKY_API_KEY_REDACTION_MARKER.includes(key)) return;
  if (rememberedKeys.delete(key)) {
    rememberedKeys.add(key);
    return;
  }
  if (key.replace(PLAKY_API_KEY_PATTERN, "") === "") return;

  rememberedKeys.add(key);
  if (rememberedKeys.size > MAX_REMEMBERED_KEYS) {
    for (const oldest of rememberedKeys) {
      rememberedKeys.delete(oldest);
      break;
    }
  }
  rememberedForms = undefined;
}

export function redactSecrets(value: string): string {
  let safe = value;
  if (rememberedKeys.size > 0) {
    rememberedForms ??= [...rememberedKeys].flatMap(keyForms).sort((left, right) => right.length - left.length);
    for (const form of rememberedForms) {
      if (safe.includes(form)) safe = safe.replaceAll(form, PLAKY_API_KEY_REDACTION_MARKER);
    }
  }
  return safe.replace(PLAKY_API_KEY_PATTERN, PLAKY_API_KEY_REDACTION_MARKER);
}

// Redacted text is often serialized JSON, where a quote or backslash in the
// key appears escaped.
function keyForms(key: string): string[] {
  const escaped = JSON.stringify(key).slice(1, -1);
  return escaped === key ? [key] : [escaped, key];
}
