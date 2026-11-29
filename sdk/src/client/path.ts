export type PathValue = string | number | boolean;

const maximumInt64 = 9_223_372_036_854_775_807n;

export function pathSegment(value: PathValue): string {
  if (value === "" || value === "." || value === "..") throw new RangeError("Invalid empty or dot path segment");
  const text = String(value);
  // encodeURIComponent throws a URIError for it that names nothing.
  if (!text.isWellFormed()) throw unpairedSurrogate("path contains");
  return encodeURIComponent(text);
}

// Names the request part and never echoes the value.
export function unpairedSurrogate(where: string): TypeError {
  return new TypeError(`Request ${where} an unpaired surrogate, which is not well-formed Unicode`);
}

export function idPathSegment(value: string | number): string {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError("ID numbers must be non-negative safe integers; use a decimal string for larger int64 IDs");
    }
    return String(value);
  }
  if (typeof value !== "string" || value.length > 19 || !/^(0|[1-9]\d*)$/.test(value) || BigInt(value) > maximumInt64) {
    throw new RangeError("IDs must be canonical non-negative signed int64 decimal strings");
  }
  return value;
}
