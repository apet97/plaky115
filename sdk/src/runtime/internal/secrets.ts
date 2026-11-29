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

const DECIMAL_INTEGER = /^-?(?:0|[1-9]\d*)$/;

// Redacts a JSON value its caller owns, in place, and returns it. Only decoded
// strings and property names are searched, so a key can never match across
// JSON syntax or inside a number. A number, and a string that is wholly a
// decimal integer (the exact form of an int64 ID), is one token: it becomes
// the marker when it equals a remembered key and is otherwise left intact,
// because a longer ID that merely contains a digits-only key is not the key.
// The walk keeps its own stack, so nesting depth cannot overflow the call
// stack.
export function redactJsonSecrets(root: unknown): unknown {
  const holder: unknown[] = [root];
  const pending: [container: object, key: string | number][] = [[holder, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [container, key] = next;
    const slot = container as Record<string | number, unknown>;
    const value = slot[key];
    if (typeof value === "string") {
      slot[key] = redactToken(value);
    } else if (typeof value === "number") {
      if (rememberedKeys.has(String(value))) slot[key] = PLAKY_API_KEY_REDACTION_MARKER;
    } else if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) pending.push([value, index]);
    } else if (value !== null && typeof value === "object") {
      const source = value as Record<string, unknown>;
      const keys = Object.keys(source);
      const names = keys.map(redactToken);
      const renamed = names.some((name, index) => name !== keys[index])
        ? Object.fromEntries(keys.map((name, index) => [names[index], source[name]]))
        : source;
      if (renamed !== source) slot[key] = renamed;
      for (const name of Object.keys(renamed)) pending.push([renamed, name]);
    }
  }
  return holder[0];
}

function redactToken(text: string): string {
  if (DECIMAL_INTEGER.test(text)) return rememberedKeys.has(text) ? PLAKY_API_KEY_REDACTION_MARKER : text;
  return redactSecrets(text);
}

// Redacted text can be serialized JSON, where a quote or backslash in the key
// appears escaped.
function keyForms(key: string): string[] {
  const escaped = JSON.stringify(key).slice(1, -1);
  return escaped === key ? [key] : [escaped, key];
}
