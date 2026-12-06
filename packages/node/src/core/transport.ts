import { NetworkError } from "./errors.js";

export type TimerHandle = unknown;

/** Time source and timers. Injectable so tests can control backoff precisely. */
export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Lets a timer stop keeping the process alive: `unref()` on Node and Bun, `Deno.unrefTimer` on Deno. */
export function unrefTimer(handle: TimerHandle): void {
  if (typeof handle === "object" && handle !== null && "unref" in handle) {
    const unref = (handle as { unref?: unknown }).unref;
    if (typeof unref === "function") unref.call(handle);
    return;
  }
  const deno = (globalThis as { Deno?: { unrefTimer?: (id: number) => void } }).Deno;
  if (typeof handle === "number" && typeof deno?.unrefTimer === "function") {
    try {
      deno.unrefTimer(handle);
    } catch {
      // The timer already fired.
    }
  }
}

/** A cancellable wait. Resolves `false` when cancelled through the signal. */
export function sleep(
  clock: Clock,
  ms: number,
  options: { signal?: AbortSignal | undefined; unref?: boolean } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const { signal } = options;
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const onAbort = (): void => {
      clock.clearTimeout(handle);
      resolve(false);
    };
    const handle = clock.setTimeout(
      () => {
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      },
      Math.max(0, ms),
    );
    if (options.unref) unrefTimer(handle);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface PostOptions {
  url: string;
  apiKey: string;
  body: string;
  userAgent: string;
  timeoutMs: number;
  fetch: FetchLike;
  clock: Clock;
  /** Aborts the request, for example when `shutdown()` runs out of time. */
  signal?: AbortSignal | undefined;
  /**
   * `"error"` where the runtime supports it. Cloudflare Workers allow only `"follow"` and
   * `"manual"`, so they use `"manual"`. Either way, a redirect is never followed.
   */
  redirect: "error" | "manual";
}

export type PostResult =
  | {
      kind: "response";
      status: number;
      requestId: string | undefined;
      /** Wait from `Retry-After`, in milliseconds. */
      retryAfterMs: number | undefined;
      /** The parsed JSON body, or `undefined` when it was empty or couldn't be parsed. */
      json: unknown;
    }
  | { kind: "failure"; error: NetworkError };

/** Reads `Retry-After` given as seconds or as an HTTP date. */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - nowMs);
}

/**
 * POSTs JSON once. Never throws: a network failure, a timeout, or a refused redirect
 * comes back as `kind: "failure"`. Redirects are refused, so the key only ever goes to the
 * configured URL.
 */
export async function postJson(options: PostOptions): Promise<PostResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = options.clock.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);
  const onOuterAbort = (): void => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", onOuterAbort, { once: true });

  try {
    let response: Response;
    try {
      response = await options.fetch(options.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": options.userAgent,
        },
        body: options.body,
        redirect: options.redirect,
        signal: controller.signal,
      });
    } catch (cause) {
      return { kind: "failure", error: failure(timedOut, cause, "The request failed") };
    }

    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      // Never followed: the key must only go to baseUrl. Usually a wrong baseUrl or a proxy.
      void response.body?.cancel().catch(() => {});
      return {
        kind: "failure",
        error: new NetworkError(
          `The API answered with a redirect (HTTP ${response.status}), which is never followed. Check baseUrl: use the exact URL, such as https://graytower.app.`,
          { code: "network_error" },
        ),
      };
    }
    const requestId = response.headers.get("request-id") ?? undefined;
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), options.clock.now());
    let json: unknown;
    try {
      const text = await response.text();
      json = text.length > 0 ? JSON.parse(text) : undefined;
    } catch (cause) {
      if (timedOut || controller.signal.aborted) {
        return { kind: "failure", error: failure(timedOut, cause, "Reading the response failed") };
      }
      json = undefined;
    }
    return { kind: "response", status: response.status, requestId, retryAfterMs, json };
  } finally {
    options.clock.clearTimeout(timer);
    options.signal?.removeEventListener("abort", onOuterAbort);
  }
}

function failure(timedOut: boolean, cause: unknown, prefix: string): NetworkError {
  if (timedOut) {
    return new NetworkError("No response before the timeout.", { code: "timeout", cause });
  }
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new NetworkError(`${prefix}: ${reason}`, { code: "network_error", cause });
}
