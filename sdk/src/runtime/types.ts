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
  /** Sent as the `Idempotency-Key` header. Plaky was observed not to deduplicate on it, and no write is ever retried. */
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
