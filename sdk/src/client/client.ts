import { PlakyResponseContractError } from "../runtime/errors.js";
import { createPace, type Pace } from "../runtime/internal/pacing.js";
import { RateLimitSink } from "../runtime/rate-limit.js";
import type { Interceptors } from "../runtime/interceptors.js";
import { request as runtimeRequest, requestWithResponse as runtimeRequestWithResponse, resolveHeaders, mergeHeadersInto } from "../runtime/http.js";
import type { PlakyRequestOptions, RawRequest } from "../runtime/http.js";
import type {
  ApiKeyProvider,
  FetchLike,
  HeaderProvider,
  PlakyApiResponse,
  PlakyRequestOverrides,
} from "../runtime/types.js";
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  normalizeServerURL,
  validateResponseLimit,
  validateRetries,
  validateTimeout,
} from "../runtime/internal/validation.js";
import { rememberApiKey } from "../runtime/internal/secrets.js";
import { SpacesResource } from "./spaces.js";
import { BoardsResource } from "./boards.js";
import { ItemsResource } from "./items.js";
import { ItemCommentsResource } from "./item-comments.js";
import { ReactionsResource } from "./reactions.js";
import { UsersResource } from "./users.js";
import { TeamsResource } from "./teams.js";
import { ItemGroupsResource } from "./item-groups.js";
import { ItemFilesResource } from "./item-files.js";

export type PlakyClientOptions = {
  apiKey: ApiKeyProvider;
  serverURL?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  maxResponseBytes?: number | undefined;
  requestsPerMinute?: number | undefined;
  headers?: HeaderProvider | undefined;
  fetch?: FetchLike | undefined;
  interceptors?: Interceptors | undefined;
  userAgent?: string | undefined;
};

export const DEFAULT_SERVER_URL = "https://api.plaky.com";

type Resolved = {
  apiKey: ApiKeyProvider;
  serverURL: string;
  timeoutMs: number;
  maxRetries: number;
  maxResponseBytes: number;
  requestsPerMinute?: number | undefined;
  headers?: HeaderProvider | undefined;
  fetch?: FetchLike | undefined;
  interceptors?: Interceptors | undefined;
  userAgent?: string | undefined;
};

function keyProvider(apiKey: ApiKeyProvider): Exclude<ApiKeyProvider, string> {
  return typeof apiKey === "string" ? () => apiKey : apiKey;
}

export class PlakyClient {
  readonly options: Resolved;
  readonly rateLimit = new RateLimitSink();
  private pace: Pace | undefined;
  readonly spaces: SpacesResource;
  readonly boards: BoardsResource;
  readonly items: ItemsResource;
  readonly comments: ItemCommentsResource;
  readonly reactions: ReactionsResource;
  readonly users: UsersResource;
  readonly teams: TeamsResource;
  readonly itemGroups: ItemGroupsResource;
  readonly itemFiles: ItemFilesResource;

  constructor(opts: PlakyClientOptions) {
    if (typeof opts.apiKey === "string") {
      assertApiKey(opts.apiKey);
      rememberApiKey(opts.apiKey);
    }
    const resolved: Resolved = {
      apiKey: keyProvider(opts.apiKey),
      serverURL: normalizeServerURL(opts.serverURL ?? DEFAULT_SERVER_URL),
      timeoutMs: opts.timeoutMs ?? 30_000,
      maxRetries: opts.maxRetries ?? 2,
      maxResponseBytes: opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
    };
    validateTimeout(resolved.timeoutMs);
    validateRetries(resolved.maxRetries);
    validateResponseLimit(resolved.maxResponseBytes);
    if (opts.requestsPerMinute !== undefined) {
      resolved.requestsPerMinute = opts.requestsPerMinute;
      this.pace = createPace(opts.requestsPerMinute);
    }
    if (opts.headers !== undefined) resolved.headers = opts.headers;
    if (opts.fetch !== undefined) resolved.fetch = opts.fetch;
    if (opts.interceptors !== undefined) resolved.interceptors = opts.interceptors;
    if (opts.userAgent !== undefined) resolved.userAgent = opts.userAgent;
    let provider = resolved.apiKey;
    Object.defineProperty(resolved, "apiKey", {
      enumerable: true,
      get: () => provider,
      set: (apiKey: ApiKeyProvider) => { provider = keyProvider(apiKey); },
    });
    this.options = resolved;
    this.spaces = new SpacesResource(this);
    this.boards = new BoardsResource(this);
    this.items = new ItemsResource(this);
    this.comments = new ItemCommentsResource(this);
    this.reactions = new ReactionsResource(this);
    this.users = new UsersResource(this);
    this.teams = new TeamsResource(this);
    this.itemGroups = new ItemGroupsResource(this);
    this.itemFiles = new ItemFilesResource(this);
  }

  withOptions(overrides: Partial<PlakyClientOptions>): PlakyClient {
    const headers = mergeHeaderProviders(this.options.headers, overrides.headers);
    const requestsPerMinute = overrides.requestsPerMinute ?? this.options.requestsPerMinute;
    const client = new PlakyClient({
      apiKey: overrides.apiKey ?? this.options.apiKey,
      serverURL: overrides.serverURL ?? this.options.serverURL,
      timeoutMs: overrides.timeoutMs ?? this.options.timeoutMs,
      maxRetries: overrides.maxRetries ?? this.options.maxRetries,
      maxResponseBytes: overrides.maxResponseBytes ?? this.options.maxResponseBytes,
      ...(requestsPerMinute !== undefined ? { requestsPerMinute } : {}),
      ...(headers !== undefined ? { headers } : {}),
      ...(overrides.fetch !== undefined ? { fetch: overrides.fetch } : this.options.fetch !== undefined ? { fetch: this.options.fetch } : {}),
      ...(overrides.interceptors !== undefined ? { interceptors: overrides.interceptors } : this.options.interceptors !== undefined ? { interceptors: this.options.interceptors } : {}),
      ...(overrides.userAgent !== undefined ? { userAgent: overrides.userAgent } : this.options.userAgent !== undefined ? { userAgent: this.options.userAgent } : {}),
    });
    if (overrides.requestsPerMinute === undefined) client.pace = this.pace;
    return client;
  }

  async request<T>(req: RawRequest, options?: PlakyRequestOverrides): Promise<T> {
    return runtimeRequest<T>(req, this.requestOptions(options));
  }

  async requestWithResponse<T>(req: RawRequest, options?: PlakyRequestOverrides): Promise<PlakyApiResponse<T>> {
    return runtimeRequestWithResponse<T>(req, this.requestOptions(options));
  }

  requestOptions(extra?: PlakyRequestOverrides): PlakyRequestOptions {
    const base: PlakyRequestOptions = {
      apiKey: keyProvider(this.options.apiKey),
      serverURL: this.options.serverURL,
      timeoutMs: this.options.timeoutMs,
      maxRetries: this.options.maxRetries,
      maxResponseBytes: this.options.maxResponseBytes,
      rateLimitSink: this.rateLimit,
    };
    const headers = mergeHeaderProviders(this.options.headers, extra?.headers);
    if (headers !== undefined) base.headers = headers;
    if (this.pace !== undefined) base.pace = this.pace;
    if (this.options.fetch !== undefined) base.fetch = this.options.fetch;
    if (this.options.interceptors !== undefined) base.interceptors = this.options.interceptors;
    if (this.options.userAgent !== undefined) base.userAgent = this.options.userAgent;
    if (extra?.signal !== undefined) base.signal = extra.signal;
    if (extra?.timeoutMs !== undefined) base.timeoutMs = extra.timeoutMs;
    if (extra?.maxRetries !== undefined) base.maxRetries = extra.maxRetries;
    if (extra?.maxResponseBytes !== undefined) base.maxResponseBytes = extra.maxResponseBytes;
    if (extra?.idempotencyKey !== undefined) base.idempotencyKey = extra.idempotencyKey;
    if (extra?.responseType !== undefined) base.responseType = extra.responseType;
    if (extra?.readOnly !== undefined) base.readOnly = extra.readOnly;
    if (extra?.onBeforeDispatch !== undefined) base.onBeforeDispatch = extra.onBeforeDispatch;
    return base;
  }
}

function assertApiKey(apiKey: string): void {
  if (apiKey.trim() === "") {
    throw new Error("PlakyClient: apiKey is required");
  }
}

function mergeHeaderProviders(left: HeaderProvider | undefined, right: HeaderProvider | undefined): HeaderProvider | undefined {
  if (!left) return right;
  if (!right) return left;

  return async () => {
    const headers = new Headers();
    mergeHeadersInto(headers, await resolveHeaders(left));
    mergeHeadersInto(headers, await resolveHeaders(right));
    return headers;
  };
}

export async function requestObject<T>(
  client: PlakyClient,
  req: RawRequest & { operationId: string },
  options?: PlakyRequestOverrides,
): Promise<T> {
  const { data: value, status, requestId } = await client.requestWithResponse<unknown>(req, options);
  const context = { method: req.method, status, ...(requestId !== undefined ? { requestId } : {}) };
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new PlakyResponseContractError(req.operationId, "/", context);
  }
  return value as T;
}
