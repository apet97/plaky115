import type { PlakyRequestOptions, RawRequest } from "../http.js";

export function isRetryStatus(status: number): boolean {
  return [408, 429, 500, 502, 503, 504].includes(status);
}

export function shouldRetryResponse(
  req: RawRequest,
  opts: Pick<PlakyRequestOptions, "idempotencyKey">,
  response: Response,
  attempt: number,
  maxRetries: number,
): boolean {
  if (attempt >= maxRetries) return false;
  if (!isRetryStatus(response.status)) return false;
  return canRetry(req, opts);
}

export function canRetryError(
  req: RawRequest,
  opts: Pick<PlakyRequestOptions, "idempotencyKey">,
  attempt: number,
  maxRetries: number,
): boolean {
  if (attempt >= maxRetries) return false;
  return canRetry(req, opts);
}

export function canRetry(req: Pick<RawRequest, "method">, _opts: Pick<PlakyRequestOptions, "idempotencyKey">, effectiveMethod: string = req.method): boolean {
  return req.method === "GET" && effectiveMethod === "GET";
}

export function retryDelay(response: Response | undefined, attempt: number): number {
  const retryAfter = response?.headers.get("retry-after");
  if (retryAfter) {
    const parsed = parseRetryAfter(retryAfter);
    if (parsed !== undefined) return parsed;
  }

  const capped = Math.min(60_000, 250 * 2 ** attempt);
  return capped / 2 + Math.random() * (capped / 2);
}

export function parseRetryAfter(header: string | null): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? Math.min(seconds, 60) * 1000 : undefined;
  }

  const standard = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d GMT$/;
  const obsolete = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d GMT$/;
  const asctime = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( [1-9]|[0-3]\d) (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d \d{4}$/;
  const oldDate = asctime.exec(value);
  const match = oldDate ?? standard.exec(value) ?? obsolete.exec(value);
  if (!match) return undefined;
  const date = new Date(oldDate ? `${value} GMT` : value);
  if (date.getUTCDate() !== Number(match[1])) return undefined;
  return Math.min(60_000, Math.max(0, date.getTime() - Date.now()));
}
