import { idPathSegment, unpairedSurrogate } from "../../client/path.js";
import { buildUserAgent } from "../user-agent.js";
import { rememberApiKey, type ApiKeyHold } from "./secrets.js";
import { assertIdempotencyHeaderValue, assertIdempotencyKey } from "./validation.js";
import type { PlakyRequestOptions, RawRequest } from "../http.js";
import type { HeaderProvider, QueryParams } from "../types.js";

type HeadersInput = NonNullable<ConstructorParameters<typeof Headers>[0]>;
type BodyInput = NonNullable<RequestInit["body"]>;

export async function buildHeaders(req: RawRequest, opts: PlakyRequestOptions, keys?: ApiKeyHold): Promise<Headers> {
  const headers = new Headers();
  headers.set("Accept", "application/json");
  try {
    headers.set("User-Agent", opts.userAgent ?? buildUserAgent());
  } catch {
    throw invalidHeaders();
  }

  const apiKey = await resolveApiKey(opts.apiKey, keys);
  mergeHeadersInto(headers, await resolveHeaders(opts.headers));
  try {
    headers.set("X-API-Key", apiKey);
  } catch {
    // The platform error quotes the rejected header value, which is the key.
    throw new Error(INVALID_API_KEY);
  }

  if (req.body !== undefined) {
    setContentTypeIfNeeded(req.body, headers);
  }

  if (opts.idempotencyKey && !headers.has("Idempotency-Key")) {
    headers.set("Idempotency-Key", opts.idempotencyKey);
  }

  return headers;
}

const defaultArrayFormat: NonNullable<RawRequest["queryArrayFormat"]> = { expand: "comma" };

// URL and URLSearchParams replace an unpaired surrogate with U+FFFD without
// saying so, so a path, query name or query value that has one is refused.
export function buildUrl(server: string, path: string, query?: QueryParams, arrayFormat?: RawRequest["queryArrayFormat"]): string {
  if (!path.isWellFormed()) throw unpairedSurrogate("path contains");
  const base = server.endsWith("/") ? server : `${server}/`;
  const url = new URL(path.replace(/^\//, ""), base);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      if (isQueryArray(value) && value.length === 0) continue;
      if (!key.isWellFormed()) throw unpairedSurrogate(QUERY_NAME_OR_VALUE);

      if (isQueryArray(value)) {
        if ((arrayFormat?.[key] ?? defaultArrayFormat[key]) === "comma") {
          url.searchParams.set(key, value.map(formatQueryValue).join(","));
        } else {
          for (const item of value) url.searchParams.append(key, formatQueryValue(item));
        }
      } else {
        url.searchParams.set(key, formatQueryValue(value));
      }
    }
  }

  return url.toString();
}

export async function resolveHeaders(headers: HeaderProvider | undefined): Promise<HeadersInput | undefined> {
  if (!headers) return undefined;
  return typeof headers === "function" ? headers() : headers;
}

export function mergeHeadersInto(target: Headers, source?: HeadersInput): void {
  if (!source) return;

  readHeaders(source, assertIdempotencyHeaderValue).forEach((value, key) => {
    if (value === "") target.delete(key);
    else target.set(key, value);
  });
}

// Headers accepts every control character except NUL, CR and LF, and fetch refuses them only once it is called.
// By then the request counts as dispatched, so a write that never left would be reported as possibly committed.
// Read here, after the interceptor and before the dispatch hook, and fetch is given what was judged. An empty
// Idempotency-Key is sent empty, as given: only the headers option removes a header by an empty value.
export function assertDispatchableHeaders(init: RequestInit): void {
  const source: unknown = init.headers;
  if (source === undefined || source === null) return;
  const headers = readHeaders(source, (value) => { if (value !== "") assertIdempotencyKey(value); });
  headers.forEach((value, name) => {
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(value)) {
      throw new TypeError(`Request header ${name} contains a control character, which HTTP cannot carry`);
    }
  });
  init.headers = headers;
}

// Reads a source once, as text, because a list or a pair in it may be an iterator, a property may be a getter and a
// value may answer differently each time. The platform then refuses what it would have refused in the source. The
// runtimes differ in whether they read a property that is not enumerable. It is read here, since leaving it out
// would drop a header that was given. The idempotency key is judged before the platform takes the spaces off it. A
// Headers is a list of pairs like any other, whose platform has taken them off already.
function readHeaders(source: unknown, assertKey: (value: string) => void): Headers {
  if (typeof source !== "object" || source === null) throw invalidHeaders();
  const pairs = Symbol.iterator in source
    ? Array.from(source as Iterable<unknown>, (pair) => {
      if (typeof pair !== "object" || pair === null || !(Symbol.iterator in pair)) throw invalidHeaders();
      return Array.from(pair as Iterable<unknown>, headerText);
    })
    : Reflect.ownKeys(source).map((name) => [headerText(name), headerText((source as Record<PropertyKey, unknown>)[name])]);
  for (const [name, value] of pairs) {
    if (name?.toLowerCase() === "idempotency-key" && value !== undefined) assertKey(value);
  }
  return platformHeaders(pairs as [string, string][]);
}

// A symbol has no text.
function headerText(value: unknown): string {
  try {
    return `${value as string}`;
  } catch {
    throw invalidHeaders();
  }
}

// The platform's own error quotes the value it refuses, which is the caller's and may be a secret.
function platformHeaders(source: HeadersInput): Headers {
  try {
    return new Headers(source);
  } catch {
    throw invalidHeaders();
  }
}

function invalidHeaders(): TypeError {
  return new TypeError("Request headers contain a name or a value that HTTP cannot carry");
}

export function serializeBody(body: unknown, headers: Headers, operationId?: string): BodyInput | undefined {
  if (body === undefined || body === null) return undefined;
  if (isBodyInit(body)) {
    // fetch encodes a string body as UTF-8 and would replace the surrogate with U+FFFD.
    if (typeof body === "string" && !body.isWellFormed()) throw unpairedSurrogate("body is a string with");
    return body;
  }

  // A view is not one of the body types above, so it would be encoded as JSON.
  if (ArrayBuffer.isView(body)) throw binaryBody();
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const idFields = operationId === undefined ? undefined : bodyIdFields.get(operationId);
  if (!idFields || typeof body !== "object" || Array.isArray(body) || isRawJson(body)) return stringifyJsonBody(body);
  if (hasNoJsonForm(body)) throw noJsonForm();
  const entries: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined) continue;
    let token: string | undefined;
    if (idFields.includes(key)) {
      if (key.endsWith("Ids")) {
        if (!Array.isArray(value)) throw new TypeError(`${key} must be an array`);
        token = `[${Array.from(value, idPathSegment).join(",")}]`;
      } else {
        token = idPathSegment(value);
      }
    } else {
      token = stringifyJsonBody(value);
    }
    if (token === undefined) continue;
    if (!key.isWellFormed()) throw unpairedSurrogate(BODY_PROPERTY_NAME);
    entries.push(`${JSON.stringify(key)}:${token}`);
  }
  return `{${entries.join(",")}}`;
}

// The one JSON encoder for request bodies and for the plan snapshots taken of
// them. It refuses, during the single serialization pass, two kinds of value
// that would not arrive as the caller wrote them.
//
// JSON.stringify writes null for values JSON cannot carry: NaN or Infinity, an
// invalid Date (its toJSON returns null), and undefined, a function or a symbol
// as an array element. The API reads null as a request to clear the value. An
// object property that holds undefined, a function or a symbol is omitted from
// the output, not sent as null, and is left alone.
//
// A string or property name with an unpaired surrogate is not well-formed
// Unicode. JSON.stringify escapes the surrogate and other encoders replace it
// with U+FFFD, so what is stored would depend on the surface that sent it.
//
// Binary data has no JSON form: a typed array becomes an object of indexes, a
// Buffer `{ type, data }`, and an ArrayBuffer, a Blob or a File `{}`.
//
// Any other object whose own state JSON cannot see becomes {} whatever it holds:
// a Map, a Set, a RegExp, an Error, a Promise, a stream, an instance that keeps
// its state in private fields. A plain object, an array, a boxed primitive, an
// object with toJSON and an instance with enumerable properties are not affected.
//
// JSON.rawJSON writes its text into the output as it is, so that text is held to
// the same rules: a number outside the range of a double and an unpaired
// surrogate are refused. Digits a double cannot hold are sent as written.
//
// The replacer returns every value unchanged, so all other output is what
// JSON.stringify alone produces.
export function stringifyJsonBody(value: unknown): string {
  return JSON.stringify(value, refuseUnfaithfulValue);
}

// JSON.stringify calls the replacer with the holder as `this` and with the
// value after toJSON has run, so `this[key]` is still the original value.
function refuseUnfaithfulValue(this: unknown, key: string, value: unknown): unknown {
  if (isRawJson(value)) {
    const read: unknown = JSON.parse(value.rawJSON);
    if (typeof read === "number" && !Number.isFinite(read)) {
      throw new TypeError("Request body contains a JSON number outside the range of a double");
    }
    if (!key.isWellFormed()) throw unpairedSurrogate(BODY_PROPERTY_NAME);
    if (typeof read === "string" && !read.isWellFormed()) throw unpairedSurrogate("body contains a string with");
    return value;
  }
  const omitted = value === undefined || typeof value === "function" || typeof value === "symbol";
  let found: string | undefined;
  if ((typeof value === "number" || value instanceof Number) && !Number.isFinite(Number(value))) {
    found = "NaN or Infinity";
  } else if (value === null) {
    const original = (this as Record<string, unknown>)[key];
    if (original instanceof Date && Number.isNaN(original.getTime())) found = "an invalid Date";
  } else if (omitted && Array.isArray(this)) {
    found = `${value === undefined ? "undefined" : typeof value === "function" ? "a function" : "a symbol"} in an array`;
  }
  if (found !== undefined) {
    throw new TypeError(`Request body contains ${found}, which JSON sends as null; pass null to clear a value`);
  }
  if (isBinary(value) || (isSerializedBuffer(value) && ArrayBuffer.isView((this as Record<string, unknown>)[key]))) throw binaryBody();
  if (hasNoJsonForm(value)) throw noJsonForm();
  if (!omitted && !key.isWellFormed()) throw unpairedSurrogate(BODY_PROPERTY_NAME);
  if ((typeof value === "string" || value instanceof String) && !String(value).isWellFormed()) {
    throw unpairedSurrogate("body contains a string with");
  }
  return value;
}

const BODY_PROPERTY_NAME = "body contains a property name with";

type RawJson = { readonly rawJSON: string };
// Absent from a runtime without JSON.rawJSON, where no caller can have made such a value.
const rawJson = JSON as { rawJSON?: (text: string) => RawJson; isRawJSON?: (value: unknown) => value is RawJson };

export function isRawJson(value: unknown): value is RawJson {
  return rawJson.isRawJSON?.(value) === true;
}

/** The number `value`, or its own text when JSON.stringify would write it differently. */
export function exactNumber(value: number, source: string | undefined): number | object {
  return source === undefined || JSON.stringify(value) === source ? value : rawJson.rawJSON?.(source) ?? value;
}

function binaryBody(): TypeError {
  return new TypeError("Request body contains binary data (an ArrayBuffer, a typed array, a Buffer, a Blob or a File), which JSON cannot carry");
}

function noJsonForm(): TypeError {
  return new TypeError("Request body contains an object with no JSON form (such as a Map, a Set, a RegExp, an Error or a Promise), which JSON sends as {}");
}

function isBinary(value: unknown): boolean {
  return ArrayBuffer.isView(value) || value instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer) ||
    (typeof Blob !== "undefined" && value instanceof Blob);
}

// A prototype whose own prototype is null is the Object.prototype of some realm, so a plain object of another
// realm is plain here too. JSON.stringify unwraps a boxed primitive, and Array.isArray holds across realms.
function hasNoJsonForm(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  if (value instanceof Number || value instanceof String || value instanceof Boolean) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype !== null && Object.getPrototypeOf(prototype) !== null && Object.keys(value).length === 0;
}

// What Buffer.prototype.toJSON returns. The replacer sees this in place of the
// Buffer, so the holder is read again only for a value of this shape.
function isSerializedBuffer(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const { type, data } = value as { type?: unknown; data?: unknown };
  return type === "Buffer" && Array.isArray(data);
}

const bodyIdFields = new Map<string, readonly string[]>([
  ["createItem", ["groupId", "parentId", "subscribedTeamIds", "subscribedUserIds"]],
  ["moveItemToGroup", ["itemGroupId"]],
  ["overrideSubscriptions", ["userIds", "teamIds"]],
  ["createItemComment", ["repliesToId"]],
  ["updateItemComment", ["repliesToId"]],
]);

async function resolveApiKey(apiKey: PlakyRequestOptions["apiKey"], keys?: ApiKeyHold): Promise<string> {
  const resolved = await (typeof apiKey === "function" ? apiKey() : apiKey);
  if (typeof resolved !== "string" || resolved.trim() === "") {
    throw new Error(INVALID_API_KEY);
  }
  rememberApiKey(resolved);
  keys?.add(resolved);
  return resolved;
}

const INVALID_API_KEY = "PlakyClient: api key provider returned an invalid value";

function setContentTypeIfNeeded(body: unknown, headers: Headers): void {
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    // Only fetch knows the multipart boundary; an inherited value would drop it.
    headers.delete("Content-Type");
  } else if (!isBodyInit(body) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
}

const QUERY_NAME_OR_VALUE = "query contains a name or value with";

function formatQueryValue(value: string | number | boolean | Date): string {
  const text = value instanceof Date ? value.toISOString() : String(value);
  if (!text.isWellFormed()) throw unpairedSurrogate(QUERY_NAME_OR_VALUE);
  return text;
}

function isQueryArray(value: QueryParams[string]): value is readonly (string | number | boolean | Date)[] {
  return Array.isArray(value);
}

function isBodyInit(value: unknown): value is BodyInput {
  return (
    typeof value === "string" ||
    value instanceof URLSearchParams ||
    value instanceof ArrayBuffer ||
    (typeof Blob !== "undefined" && value instanceof Blob) ||
    (typeof FormData !== "undefined" && value instanceof FormData) ||
    (typeof ReadableStream !== "undefined" && value instanceof ReadableStream)
  );
}
