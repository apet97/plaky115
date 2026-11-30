import { idPathSegment, unpairedSurrogate } from "../../client/path.js";
import { buildUserAgent } from "../user-agent.js";
import { rememberApiKey, type ApiKeyHold } from "./secrets.js";
import { assertIdempotencyHeaderValue } from "./validation.js";
import type { PlakyRequestOptions, RawRequest } from "../http.js";
import type { HeaderProvider, QueryParams } from "../types.js";

type HeadersInput = NonNullable<ConstructorParameters<typeof Headers>[0]>;
type BodyInput = NonNullable<RequestInit["body"]>;

export async function buildHeaders(req: RawRequest, opts: PlakyRequestOptions, keys?: ApiKeyHold): Promise<Headers> {
  const headers = new Headers();
  headers.set("Accept", "application/json");
  headers.set("User-Agent", opts.userAgent ?? buildUserAgent());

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

  // Read before the platform does: its own error for a value it refuses quotes that value. The pairs are
  // read once and handed on, because a source may be an iterator that cannot be read a second time.
  const pairs: HeadersInput = Symbol.iterator in source ? Array.from(source as Iterable<[string, string]>) : source;
  for (const [name, value] of Array.isArray(pairs) ? pairs : Object.entries(pairs)) {
    if (String(name).toLowerCase() === "idempotency-key") assertIdempotencyHeaderValue(String(value));
  }
  new Headers(pairs).forEach((value, key) => {
    if (value === "") target.delete(key);
    else target.set(key, value);
  });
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
  if (!idFields || typeof body !== "object" || Array.isArray(body)) return stringifyJsonBody(body);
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
// The replacer returns every value unchanged, so all other output is what
// JSON.stringify alone produces.
export function stringifyJsonBody(value: unknown): string {
  return JSON.stringify(value, refuseUnfaithfulValue);
}

// JSON.stringify calls the replacer with the holder as `this` and with the
// value after toJSON has run, so `this[key]` is still the original value.
function refuseUnfaithfulValue(this: unknown, key: string, value: unknown): unknown {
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
  if (!omitted && !key.isWellFormed()) throw unpairedSurrogate(BODY_PROPERTY_NAME);
  if ((typeof value === "string" || value instanceof String) && !String(value).isWellFormed()) {
    throw unpairedSurrogate("body contains a string with");
  }
  return value;
}

const BODY_PROPERTY_NAME = "body contains a property name with";

function binaryBody(): TypeError {
  return new TypeError("Request body contains binary data (an ArrayBuffer, a typed array, a Buffer, a Blob or a File), which JSON cannot carry");
}

function isBinary(value: unknown): boolean {
  return ArrayBuffer.isView(value) || value instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer) ||
    (typeof Blob !== "undefined" && value instanceof Blob);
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
