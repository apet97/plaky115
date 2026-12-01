import { PlakyError, PlakyReadOnlyError, PlakyUnexpectedStatusError, PlakyAbortError, PlakyConnectionError, PlakyDecodeError, PlakyResponseTooLargeError, PlakyTimeoutError, classify } from "./errors.js";
import { assertDispatchableHeaders, buildHeaders, buildUrl, serializeBody } from "./internal/request-builders.js";
import { onDispatchPhase, requestFailures, attemptError, createAttemptDeadline, doFetch, getFetch, withAttemptDeadline, type AttemptDeadline } from "./internal/fetcher.js";
import { assertCreatedId, getRequestId, parseErrorBody, parseResponse } from "./internal/responses.js";
import { canRetry, canRetryError, parseRetryAfter, retryDelay, shouldRetryResponse } from "./internal/retry-policy.js";
import type { Interceptors } from "./interceptors.js";
import { delay, type Pace } from "./internal/pacing.js";
import type { RateLimitSink } from "./rate-limit.js";
import type { ApiKeyProvider, FetchLike, HeaderProvider, PlakyApiResponse, QueryParams, ResponseType } from "./types.js";
import { assertTrustedRequestURL, validateRequestOptions } from "./internal/validation.js";
import { holdApiKeys, type ApiKeyHold } from "./internal/secrets.js";

export { mergeHeadersInto, resolveHeaders } from "./internal/request-builders.js";

export type RawRequest = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: QueryParams | undefined;
  sensitiveOutput?: boolean | undefined;
  requireCreatedId?: boolean | undefined;
  expectedStatuses?: readonly number[] | undefined;
  queryArrayFormat?: Readonly<Record<string, "comma" | "repeat">> | undefined;
  body?: unknown;
  operationId?: string | undefined;
  responseType?: ResponseType | undefined;
};

export type PlakyRequestOptions = {
  [onDispatchPhase]?: (phase: "preflight" | "request" | "response", status?: number) => void;
  readOnly?: boolean | undefined;
  onBeforeDispatch?: (() => void) | undefined;
  apiKey: ApiKeyProvider;
  serverURL: string;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  maxResponseBytes?: number | undefined;
  headers?: HeaderProvider | undefined;
  fetch?: FetchLike | undefined;
  interceptors?: Interceptors | undefined;
  signal?: AbortSignal | undefined;
  rateLimitSink?: RateLimitSink | undefined;
  pace?: Pace | undefined;
  /** Sent as the `Idempotency-Key` header. Plaky was observed not to deduplicate on it, and no write is ever retried. */
  idempotencyKey?: string | undefined;
  userAgent?: string | undefined;
  responseType?: ResponseType | undefined;
};

export async function request<T>(req: RawRequest, opts: PlakyRequestOptions): Promise<T> {
  const response = await requestWithResponse<T>(req, opts);
  return response.data;
}

export async function requestWithResponse<T>(req: RawRequest, opts: PlakyRequestOptions): Promise<PlakyApiResponse<T>> {
  const keys = holdApiKeys();
  try {
    return await send<T>(req, opts, keys);
  } finally {
    keys.release();
  }
}

async function send<T>(given: RawRequest, opts: PlakyRequestOptions, keys: ApiKeyHold): Promise<PlakyApiResponse<T>> {
  opts[onDispatchPhase]?.("preflight");
  const validated = validateRequestOptions(opts);
  const fetchFn = getFetch(opts.fetch);
  const req = readRequest(given);
  const operationId = req.operationId ?? `${req.method} ${req.path}`;
  const originalMethod = req.method;
  const readOnly = opts.readOnly;
  let message: { url: string; body: ReturnType<typeof serializeBody> } | undefined;

  for (let attempt = 0; ; attempt++) {
    let deadline: AttemptDeadline | undefined;
    let effectiveMethod: string = originalMethod;
    let status: number | undefined;
    try {
      const { url, body } = message ??= {
        url: buildUrl(validated.serverURL, req.path, req.query, req.queryArrayFormat),
        body: serializeBody(req.body, req.operationId),
      };
      const turn = opts.pace?.(opts.signal);
      if (turn) await turn;
      deadline = createAttemptDeadline(opts.signal, validated.timeoutMs);
      const headers = await withAttemptDeadline(deadline, Promise.resolve().then(() => buildHeaders(req, opts, keys)));
      const init: RequestInit = { method: originalMethod, headers, signal: deadline.signal };

      if (body !== undefined) init.body = body;

      const intercepted = await withAttemptDeadline(
        deadline,
        Promise.resolve().then(() => opts.interceptors?.request
          ? opts.interceptors.request({ url, init, operationId })
          : { url, init }),
      );
      const requestURL = intercepted.url;
      assertTrustedRequestURL(validated.serverURL, requestURL);
      const finalInit: RequestInit = { ...intercepted.init, signal: deadline.signal, redirect: "manual" };
      const method = (finalInit.method ?? originalMethod).toUpperCase();
      finalInit.method = method;
      effectiveMethod = method;
      if (readOnly && method !== "GET") throw new PlakyReadOnlyError("Read-only requests require an effective GET method.");
      if (method !== originalMethod) throw new PlakyError("Request interceptor cannot change HTTP method.");
      assertDispatchableHeaders(finalInit);
      const maxRetries = canRetry({ method: originalMethod }, opts, method) ? validated.maxRetries : 0;

      let response: Response;
      opts[onDispatchPhase]?.("request");
      if (deadline.signal.aborted) throw attemptError(deadline, deadline.signal.reason);
      opts.onBeforeDispatch?.();
      try {
        response = await doFetch(fetchFn, requestURL, finalInit, deadline);
      } catch (error) {
        if (error instanceof PlakyAbortError) throw error;

        if (error instanceof PlakyTimeoutError) {
          if (canRetryError(req, opts, attempt, maxRetries)) {
            await delay(retryDelay(undefined, attempt), opts.signal);
            continue;
          }
          throw error;
        }

        const connectionError =
          error instanceof PlakyConnectionError
            ? error
            : new PlakyConnectionError("Connection error while communicating with the Plaky API.", { cause: error });

        if (canRetryError(req, opts, attempt, maxRetries)) {
          await delay(retryDelay(undefined, attempt), opts.signal);
          continue;
        }

        throw connectionError;
      }

      status = response.status;
      opts[onDispatchPhase]?.("response", response.status);
      opts.rateLimitSink?.observe(response.headers);

      if (shouldRetryResponse(req, opts, response, attempt, maxRetries)) {
        await cancelRetryBody(response, deadline);
        await delay(retryDelay(response, attempt), opts.signal);
        continue;
      }

      const requestId = req.sensitiveOutput ? undefined : getRequestId(response.headers);
      const responseType = req.responseType ?? opts.responseType ?? "json";

      if (!response.ok) {
        if (req.sensitiveOutput) {
          void response.body?.cancel().catch(() => undefined);
          throw classify({
            status: response.status, method, url: requestURL, headers: new Headers(),
            problem: { family: "unknown", status: response.status, message: "Item file download failed." },
          });
        }
        let errorBody: unknown;
        try {
          errorBody = await withAttemptDeadline(deadline, parseErrorBody(response, validated.maxResponseBytes, deadline.signal));
        } catch (error) {
          if (error instanceof PlakyResponseTooLargeError) throw error;
          if (deadline.cause() !== undefined) throw attemptError(deadline, error);
          throw new PlakyDecodeError("Failed to parse the Plaky API error body.", {
            cause: error,
            status: response.status,
            ...(requestId !== undefined ? { requestId } : {}),
          });
        }
        if (opts.interceptors?.response) {
          await withAttemptDeadline(deadline, Promise.resolve().then(() => opts.interceptors?.response?.({
            url: requestURL,
            response,
            body: errorBody,
            operationId,
          })));
        }

        const errorInput = {
          status: response.status,
          method,
          url: requestURL,
          headers: response.headers,
          body: errorBody,
        };
        const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
        throw classify({
          ...errorInput,
          ...(requestId !== undefined ? { requestId } : {}),
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        });
      }

      if (req.expectedStatuses && !req.expectedStatuses.includes(response.status)) {
        void response.body?.cancel().catch(() => undefined);
        if (method !== "GET") throw new PlakyUnexpectedStatusError(response.status, method, requestId);
        throw new PlakyDecodeError(`Unexpected HTTP ${response.status} for GET.`, {
          status: response.status, ...(!req.sensitiveOutput && requestId !== undefined ? { requestId } : {}),
        });
      }

      const handoff = responseType === "stream" && opts.interceptors?.response ? new AbortController() : undefined;
      const streamSignal = handoff && opts.signal ? AbortSignal.any([handoff.signal, opts.signal]) : handoff?.signal ?? opts.signal;
      let data: T;
      try {
        data = await withAttemptDeadline(deadline, parseResponse<T>(response, responseType, validated.maxResponseBytes, responseType === "stream" ? streamSignal : deadline.signal));
      } catch (error) {
        handoff?.abort();
        if (error instanceof PlakyResponseTooLargeError) throw error;
        if (deadline.cause() !== undefined) throw attemptError(deadline, error);
        if (req.sensitiveOutput) {
          throw new PlakyDecodeError("Failed to parse the Plaky API response body.", { status: response.status });
        }
        throw new PlakyDecodeError("Failed to parse the Plaky API response body.", {
          cause: error,
          status: response.status,
          ...(requestId !== undefined ? { requestId } : {}),
        });
      }

      if (opts.interceptors?.response) {
        try {
          await withAttemptDeadline(deadline, Promise.resolve().then(() => opts.interceptors?.response?.({
            url: requestURL,
            response,
            body: data,
            operationId,
          })));
        } catch (error) {
          handoff?.abort();
          throw error;
        }
      }

      if (req.requireCreatedId) assertCreatedId(data, operationId, { method, status: response.status, requestId });
      return {
        data,
        status: response.status,
        headers: response.headers,
        ...(requestId !== undefined ? { requestId } : {}),
      };
    } catch (cause) {
      const method = originalMethod === "GET" ? effectiveMethod : originalMethod;
      const freshError = cause instanceof Object && !requestFailures.has(cause);
      const error = freshError ? cause : new PlakyError(cause instanceof Error ? cause.message : "Request failed.", { cause });
      requestFailures.set(error, { method, ...(status === undefined ? {} : { status }) });
      throw error;
    } finally {
      deadline?.dispose();
    }
  }
}

function readRequest(
  { method, path, query, queryArrayFormat, body, operationId, responseType, expectedStatuses, requireCreatedId, sensitiveOutput }: RawRequest,
): RawRequest {
  return { method, path, query, queryArrayFormat, body, operationId, responseType, expectedStatuses, requireCreatedId, sensitiveOutput };
}

async function cancelRetryBody(response: Response, deadline: AttemptDeadline): Promise<void> {
  if (!response.body) return;
  await withAttemptDeadline(deadline, response.body.cancel());
}
