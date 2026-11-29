import { idPathSegment } from "../../client/path.js";
import { buildUserAgent } from "../user-agent.js";
import { rememberApiKey } from "./secrets.js";
import type { PlakyRequestOptions, RawRequest } from "../http.js";
import type { HeaderProvider, QueryParams } from "../types.js";

type HeadersInput = NonNullable<ConstructorParameters<typeof Headers>[0]>;
type BodyInput = NonNullable<RequestInit["body"]>;

export async function buildHeaders(req: RawRequest, opts: PlakyRequestOptions): Promise<Headers> {
  const headers = new Headers();
  headers.set("Accept", "application/json");
  headers.set("User-Agent", opts.userAgent ?? buildUserAgent());

  const apiKey = await resolveApiKey(opts.apiKey);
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

export function buildUrl(server: string, path: string, query?: QueryParams, arrayFormat?: RawRequest["queryArrayFormat"]): string {
  const base = server.endsWith("/") ? server : `${server}/`;
  const url = new URL(path.replace(/^\//, ""), base);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;

      if (isQueryArray(value)) {
        if (value.length === 0) continue;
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

  new Headers(source).forEach((value, key) => {
    if (value === "") target.delete(key);
    else target.set(key, value);
  });
}

export function serializeBody(body: unknown, headers: Headers, operationId?: string): BodyInput | undefined {
  if (body === undefined || body === null) return undefined;
  if (isBodyInit(body)) return body;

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
    if (token !== undefined) entries.push(`${JSON.stringify(key)}:${token}`);
  }
  return `{${entries.join(",")}}`;
}

// The one JSON encoder for request bodies and for the plan snapshots taken of
// them. JSON has no NaN or Infinity and JSON.stringify writes null in their
// place, which the API reads as a request to clear the value, so a non-finite
// number is refused here, during the single serialization pass. The replacer
// returns every value unchanged, so all other output is what JSON.stringify
// alone produces.
export function stringifyJsonBody(value: unknown): string {
  return JSON.stringify(value, refuseNonFiniteNumber);
}

function refuseNonFiniteNumber(_key: string, value: unknown): unknown {
  if ((typeof value === "number" || value instanceof Number) && !Number.isFinite(Number(value))) {
    throw new TypeError("Request body contains NaN or Infinity, which JSON sends as null; pass null to clear a value");
  }
  return value;
}

const bodyIdFields = new Map<string, readonly string[]>([
  ["createItem", ["groupId", "parentId", "subscribedTeamIds", "subscribedUserIds"]],
  ["moveItemToGroup", ["itemGroupId"]],
  ["overrideSubscriptions", ["userIds", "teamIds"]],
  ["createItemComment", ["repliesToId"]],
  ["updateItemComment", ["repliesToId"]],
]);

async function resolveApiKey(apiKey: PlakyRequestOptions["apiKey"]): Promise<string> {
  const resolved = await (typeof apiKey === "function" ? apiKey() : apiKey);
  if (typeof resolved !== "string" || resolved.trim() === "") {
    throw new Error(INVALID_API_KEY);
  }
  rememberApiKey(resolved);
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

function formatQueryValue(value: string | number | boolean | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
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
