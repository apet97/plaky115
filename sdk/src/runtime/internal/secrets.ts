const PLAKY_API_KEY_PATTERN = /plk_[A-Za-z0-9_-]+/g;
const PLAKY_API_KEY_REDACTION_MARKER = "[REDACTED_PLAKY_API_KEY]";

const MIN_REMEMBERED_KEY_LENGTH = 8;
const MAX_REMEMBERED_KEYS = 64;

const rememberedKeys = new Set<string>();
const heldKeys = new Map<string, number>();
let rememberedForms: readonly string[] | undefined;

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
  add(apiKey: string): void;
  release(): void;
};

export function holdApiKeys(): ApiKeyHold {
  const keys = new Set<string>();
  let released = false;
  return {
    add(apiKey) {
      const key = trackedKey(apiKey);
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

function keyForms(key: string): string[] {
  const escaped = JSON.stringify(key).slice(1, -1);
  return escaped === key ? [key] : [escaped, key];
}
