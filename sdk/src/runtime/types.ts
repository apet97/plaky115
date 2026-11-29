// `RequestInfo`, `HeadersInit` and `BodyInit` exist only in the DOM lib. These
// types derive from globals that `@types/node` declares too, so the published
// declarations also resolve in a Node-only project.
export type FetchLike = (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>;

export type ApiKeyProvider = string | (() => string | Promise<string>);

type HeadersInput = NonNullable<ConstructorParameters<typeof Headers>[0]>;

export type HeaderProvider = HeadersInput | (() => HeadersInput | Promise<HeadersInput>);

export type QueryPrimitive = string | number | boolean | Date;
export type QueryValue = QueryPrimitive | readonly QueryPrimitive[] | null | undefined;
export type QueryParams = Record<string, QueryValue>;

export type ResponseType = "json" | "text" | "bytes" | "stream" | "void";

export type PlakyRequestOverrides = {
  readOnly?: boolean | undefined;
  onBeforeDispatch?: (() => void) | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  maxResponseBytes?: number | undefined;
  headers?: HeaderProvider | undefined;
  /**
   * Forwarded unchanged as the `Idempotency-Key` header; the SDK never generates
   * one. On 2026-11-29 Plaky was observed not to deduplicate on this header (two
   * `POST` requests with one key created two comments), so the SDK never retries
   * a write, with or without a key.
   */
  idempotencyKey?: string | undefined;
  responseType?: ResponseType | undefined;
};

export type ResourceRequestOverrides = Omit<PlakyRequestOverrides, "responseType">;

export type PlakyApiResponse<T> = {
  data: T;
  status: number;
  headers: Headers;
  requestId?: string | undefined;
};
