import type { ResponseType } from "../types.js";
import { idPathSegment } from "../../client/path.js";
import { PlakyResponseContractError, PlakyResponseTooLargeError } from "../errors.js";
import { redact } from "../redact.js";
import { DEFAULT_MAX_RESPONSE_BYTES } from "./validation.js";

export async function parseResponse<T>(response: Response, responseType: ResponseType, limit = DEFAULT_MAX_RESPONSE_BYTES, signal?: AbortSignal): Promise<T> {
  if (responseType === "void" || response.status === 204 || response.status === 205) {
    await response.body?.cancel();
    return undefined as T;
  }

  if (responseType === "stream") {
    const stream = response.body;
    return (stream && signal ? stream.pipeThrough(new TransformStream(), { signal }) : stream) as T;
  }
  const bytes = await readBounded(response, limit, signal);
  if (responseType === "bytes") return bytes as T;
  const text = new TextDecoder().decode(bytes);
  if (responseType === "text") return text as T;

  if (!text) return undefined as T;
  try {
    return parseJSONPreservingInt64(text) as T;
  } catch (error) {
    // The parser's message quotes a fragment of the body, which can be part of
    // a credential that redaction would only recognize whole.
    if (redact(text) === text) throw error;
    throw new SyntaxError("Response body is not valid JSON.");
  }
}

export async function parseErrorBody(response: Response, limit = DEFAULT_MAX_RESPONSE_BYTES, signal?: AbortSignal): Promise<unknown> {
  const text = new TextDecoder().decode(await readBounded(response, limit, signal));
  if (!text) return undefined;

  try {
    return parseJSONPreservingInt64(text);
  } catch {
    return text;
  }
}

const numberSources = new WeakMap<object, Map<string, { source: string; decoded: number | string }>>();

export function sourceNumber(parent: object, key: string, value: unknown): string | undefined {
  const token = numberSources.get(parent)?.get(key);
  return token && Object.is(token.decoded, value) ? token.source : undefined;
}

export function assertCreatedId(value: unknown, operationId: string, context: { method: string; status: number; requestId: string | undefined }): void {
  const details = { method: context.method, status: context.status, ...(context.requestId === undefined ? {} : { requestId: context.requestId }) };
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new PlakyResponseContractError(operationId, "/", details);
  }
  const id = (value as Record<string, unknown>)["id"];
  try {
    if (!Object.hasOwn(value, "id") || (typeof id !== "number" && typeof id !== "string")) throw new RangeError();
    idPathSegment(sourceNumber(value, "id", id) ?? id);
  } catch {
    throw new PlakyResponseContractError(operationId, "/id", details);
  }
}

function decodeNumber(parent: object, key: string, source: string): number | string {
  const value = Number(source);
  const unsafeInteger = !Number.isSafeInteger(value) && /^-?\d+$/.test(source);
  const decoded = unsafeInteger ? source : value;
  if (unsafeInteger || JSON.stringify(value) !== source) {
    let sources = numberSources.get(parent);
    if (!sources) {
      sources = new Map();
      numberSources.set(parent, sources);
    }
    sources.set(key, { source, decoded });
  }
  return decoded;
}

const supportsNumberSource = JSON.parse("1", (_key, _value, context?: { source?: string }) => context?.source) === "1";

export function parseJSONPreservingInt64(text: string): unknown {
  if (supportsNumberSource) {
    return JSON.parse(text, function (this: object, key: string, value: unknown, context?: { source?: string }) {
      return typeof value === "number" ? decodeNumber(this, key, context!.source!) : value;
    });
  }

  JSON.parse(text);
  const tokens = /"(?:[^"\\]|\\[\s\S])*"(\s*:)?|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  const tagged = text.replace(tokens, (token: string, keySuffix?: string) => {
    if (keySuffix) return token;
    return token.startsWith('"') ? '"s' + token.slice(1) : '"n' + token + '"';
  });
  return JSON.parse(tagged, function (this: object, key: string, value: unknown) {
    if (typeof value !== "string") return value;
    return value.startsWith("s") ? value.slice(1) : decodeNumber(this, key, value.slice(1));
  });
}

async function readBounded(response: Response, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > limit) {
    await response.body?.cancel();
    throw new PlakyResponseTooLargeError(limit, response.status);
  }
  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await readChunk(reader, signal);
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new PlakyResponseTooLargeError(limit, response.status);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>, signal?: AbortSignal): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!signal) return reader.read();
  if (signal.aborted) {
    await reader.cancel().catch(() => undefined);
    throw new DOMException("The response body read was aborted.", "AbortError");
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void reader.cancel().catch(() => undefined);
      reject(new DOMException("The response body read was aborted.", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

export function getRequestId(headers: Headers): string | undefined {
  const requestId = headers.get("x-request-id") ?? headers.get("request-id") ?? headers.get("x-correlation-id");
  return requestId === null ? undefined : redact(requestId);
}
