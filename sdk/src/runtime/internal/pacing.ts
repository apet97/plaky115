import { PlakyAbortError } from "../errors.js";

export type Pace = (signal?: AbortSignal) => Promise<void> | undefined;

const MAX_REQUESTS_PER_MINUTE = 60_000;

export function createPace(requestsPerMinute: number): Pace {
  if (typeof requestsPerMinute !== "number" || !(requestsPerMinute > 0 && requestsPerMinute <= MAX_REQUESTS_PER_MINUTE)) {
    throw new Error(`PlakyClient: requestsPerMinute must be a number above 0 and at most ${MAX_REQUESTS_PER_MINUTE}`);
  }
  const interval = 60_000 / requestsPerMinute;
  let next = 0;
  return signal => {
    const now = performance.now();
    const turn = Math.max(now, next);
    next = turn + interval;
    return turn > now ? delay(Math.ceil(turn - now), signal) : undefined;
  };
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new PlakyAbortError("Request was aborted."));

  return new Promise((resolve, reject) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new PlakyAbortError("Request was aborted."));
    };

    timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
