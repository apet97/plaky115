const PLAKY_API_KEY_PATTERN = /plk_[A-Za-z0-9_-]+/g;
const PLAKY_API_KEY_REDACTION_MARKER = "[REDACTED_PLAKY_API_KEY]";

// A shorter value is too likely to be ordinary text, so it is never remembered.
const MIN_REMEMBERED_KEY_LENGTH = 8;
const MAX_REMEMBERED_KEYS = 64;

// Configured keys the pattern does not cover in full, least recently used
// first. Nothing exports this set or a way to read it. It serves calls that
// have no request to ask: redact and redactRecord on their own.
const rememberedKeys = new Set<string>();
// Keys of the requests in flight, with the number of requests holding each.
// A held key is redacted until its last request settles, however many other
// keys the process uses meanwhile.
const heldKeys = new Map<string, number>();
let rememberedForms: readonly string[] | undefined;

// The key as it is matched, or undefined when it is never tracked.
function trackedKey(apiKey: string): string | undefined {
  const key = apiKey.trim();
  if (key.length < MIN_REMEMBERED_KEY_LENGTH || PLAKY_API_KEY_REDACTION_MARKER.includes(key)) return undefined;
  return key.replace(PLAKY_API_KEY_PATTERN, "") === "" ? undefined : key;
}

export function rememberApiKey(apiKey: string): void {
  const key = trackedKey(apiKey);
  if (key === undefined) return;
  if (rememberedKeys.delete(key)) {
    rememberedKeys.add(key);
    return;
  }

  rememberedKeys.add(key);
  if (rememberedKeys.size > MAX_REMEMBERED_KEYS) {
    for (const oldest of rememberedKeys) {
      rememberedKeys.delete(oldest);
      break;
    }
  }
  rememberedForms = undefined;
}

export type ApiKeyHold = {
  /** Holds one more key for this request, such as each key a provider returns. */
  add(apiKey: string): void;
  /** Lets go of every key added, leaving each as the most recently remembered. */
  release(): void;
};

// One per request. Every error and every piece of response metadata the
// request produces is built while its keys are held.
export function holdApiKeys(): ApiKeyHold {
  const keys = new Set<string>();
  let released = false;
  return {
    add(apiKey) {
      const key = trackedKey(apiKey);
      // A provider can answer after its request timed out; nothing would release that key.
      if (released || key === undefined || keys.has(key)) return;
      keys.add(key);
      heldKeys.set(key, (heldKeys.get(key) ?? 0) + 1);
      rememberedForms = undefined;
    },
    release() {
      released = true;
      for (const key of keys) {
        const holders = (heldKeys.get(key) ?? 1) - 1;
        if (holders > 0) heldKeys.set(key, holders);
        else heldKeys.delete(key);
        rememberApiKey(key);
      }
      keys.clear();
      rememberedForms = undefined;
    },
  };
}

function isTrackedKey(text: string): boolean {
  return rememberedKeys.has(text) || heldKeys.has(text);
}

export function redactSecrets(value: string): string {
  let safe = value;
  if (rememberedKeys.size > 0 || heldKeys.size > 0) {
    rememberedForms ??= [...new Set([...rememberedKeys, ...heldKeys.keys()])].flatMap(keyForms).sort((left, right) => right.length - left.length);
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
//
// `keep` names whole tokens the caller writes itself as constants: a property
// name in `names` or a string value in `values` is left as it is. A token that
// only contains one, or holds one in the other position, is redacted as usual.
export type KeptTokens = { names?: ReadonlySet<string> | undefined; values?: ReadonlySet<string> | undefined };

export function redactJsonSecrets(root: unknown, keep: KeptTokens = {}): unknown {
  const name = (text: string) => (keep.names?.has(text) === true ? text : redactToken(text));
  const holder: unknown[] = [root];
  const pending: [container: object, key: string | number][] = [[holder, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [container, key] = next;
    const slot = container as Record<string | number, unknown>;
    const value = slot[key];
    if (typeof value === "string") {
      if (keep.values?.has(value) !== true) slot[key] = redactToken(value);
    } else if (typeof value === "number") {
      if (isTrackedKey(String(value))) slot[key] = PLAKY_API_KEY_REDACTION_MARKER;
    } else if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) pending.push([value, index]);
    } else if (value !== null && typeof value === "object") {
      const source = value as Record<string, unknown>;
      const keys = Object.keys(source);
      const names = keys.map(name);
      const renamed = names.some((redacted, index) => redacted !== keys[index])
        ? Object.fromEntries(keys.map((original, index) => [names[index], source[original]]))
        : source;
      if (renamed !== source) slot[key] = renamed;
      for (const member of Object.keys(renamed)) pending.push([renamed, member]);
    }
  }
  return holder[0];
}

function redactToken(text: string): string {
  if (DECIMAL_INTEGER.test(text)) return isTrackedKey(text) ? PLAKY_API_KEY_REDACTION_MARKER : text;
  return redactSecrets(text);
}

// Redacted text can be serialized JSON, where a quote or backslash in the key
// appears escaped.
function keyForms(key: string): string[] {
  const escaped = JSON.stringify(key).slice(1, -1);
  return escaped === key ? [key] : [escaped, key];
}
