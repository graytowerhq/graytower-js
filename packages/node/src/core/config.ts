import { AuthError, type GraytowerError, ValidationError } from "./errors.js";
import type { Clock, FetchLike } from "./transport.js";

export type FlushMode = "auto" | "immediate" | "batched";

/** Any logger with these methods: `console`, pino, winston, and most others fit. */
export interface Logger {
  debug(message: string, ...meta: unknown[]): void;
  warn(message: string, ...meta: unknown[]): void;
  error(message: string, ...meta: unknown[]): void;
}

/** The part of a Cloudflare Workers or Vercel context the client needs. */
export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface RetryOptions {
  /** How long queued events (`track()`) keep being retried before they're dropped and reported. Default 30 minutes. */
  maxQueuedRetryMs?: number;
  /** Attempts for `send()` and `payments.attribute()`. Default 3. */
  maxDirectAttempts?: number;
  /** Time limit for one `send()` or `payments.attribute()` call, retries included. Default 5 seconds. */
  maxDirectMs?: number;
}

export interface GraytowerOptions {
  /** A **Custom events** server key (`gts_…`). Defaults to `GRAYTOWER_SERVER_EVENT_KEY`. Without one, events are a no-op. */
  apiKey?: string | undefined;
  /** A **Stripe attribution** server key, used only by `payments.attribute()`. Defaults to `GRAYTOWER_STRIPE_ATTRIBUTION_KEY`. */
  paymentsApiKey?: string | undefined;
  /** Default `https://graytower.app`. Must be `https://`, except for localhost. */
  baseUrl?: string | undefined;
  /** Allow a plain `http://` `baseUrl` that isn't localhost. The key is then sent unencrypted. */
  allowInsecureHttp?: boolean | undefined;
  /** Turns the client into a no-op on purpose, for tests and local development. */
  disabled?: boolean | undefined;
  /** Send once this many events are queued. Default 20. */
  flushAt?: number | undefined;
  /** Send queued events at most this long after the first one. Default 5000 ms. */
  flushIntervalMs?: number | undefined;
  /**
   * `"auto"` (default) sends right away on serverless platforms and Edge/Workers, and batches on
   * long-running servers. `"immediate"` and `"batched"` override the detection.
   */
  flushMode?: FlushMode | undefined;
  /** Queued events kept at most; the oldest are dropped and reported beyond this. Default 1000. */
  maxQueueSize?: number | undefined;
  /** Time limit for one HTTP request. Default 10000 ms. */
  timeoutMs?: number | undefined;
  retry?: RetryOptions | undefined;
  /** Log requests, responses, and `Request-Id`s. Never logs the key or event params. */
  debug?: boolean | undefined;
  /** Default `console`. */
  logger?: Logger | undefined;
  /**
   * Called for every problem: events that were dropped or rejected, and invalid input to
   * `track()`. Without it, each error code is logged at most once every 5 minutes.
   */
  onError?: ((error: GraytowerError) => void) | undefined;
  /** Default: the global `fetch`. */
  fetch?: FetchLike | undefined;
  /**
   * Cloudflare Workers (or any platform with `waitUntil`): pass the request's `ctx`, and every
   * delivery is registered with `ctx.waitUntil()`. Create one client per request on Workers.
   */
  ctx?: WaitUntilContext | undefined;
  /** @internal Time source for tests. */
  clock?: Clock | undefined;
  /** @internal Random source for backoff jitter, for tests. */
  random?: (() => number) | undefined;
}

/** What the entry point (Node or Edge) knows about where it runs. */
export interface Platform {
  /** Reads an environment variable, if the runtime has them. */
  env(name: string): string | undefined;
  runtime: { name: string; version: string };
  /** Whether `flushMode: "auto"` should send right away. */
  immediateByDefault: boolean;
}

export type KeyState =
  | { kind: "ok"; key: string }
  | { kind: "missing" }
  | { kind: "invalid"; error: AuthError };

export interface ResolvedConfig {
  eventsKey: KeyState;
  paymentsKey: KeyState;
  disabled: boolean;
  baseUrl: string;
  flushAt: number;
  flushIntervalMs: number;
  immediate: boolean;
  maxQueueSize: number;
  timeoutMs: number;
  maxQueuedRetryMs: number;
  maxDirectAttempts: number;
  maxDirectMs: number;
  /** An invalid option. Events become a no-op and direct calls reject with it. */
  configError: ValidationError | undefined;
}

export const DEFAULTS = {
  baseUrl: "https://graytower.app",
  flushAt: 20,
  flushIntervalMs: 5000,
  maxQueueSize: 1000,
  timeoutMs: 10_000,
  maxQueuedRetryMs: 30 * 60_000,
  maxDirectAttempts: 3,
  maxDirectMs: 5000,
} as const;

export const ENV = {
  eventsKey: "GRAYTOWER_SERVER_EVENT_KEY",
  paymentsKey: "GRAYTOWER_STRIPE_ATTRIBUTION_KEY",
} as const;

const OTHER_KEYS: Record<string, string> = {
  gtr_: "a read analytics key (gtr_)",
  gta_: "an account token (gta_)",
  gtc_: "a crawler hits key (gtc_)",
  gtp_: "a first-party proxy secret (gtp_)",
};

/** Checks a key's prefix before anything is sent, so a wrong key gets a clear message instead of a 403 on every request. */
export function checkKey(raw: string | undefined, purpose: "events" | "payments"): KeyState {
  const key = raw?.trim();
  if (!key) return { kind: "missing" };
  const wanted =
    purpose === "events"
      ? "a Custom events server key (gts_…)"
      : "a Stripe attribution server key (gts_…)";
  const option = purpose === "events" ? "apiKey" : "paymentsApiKey";
  if ((key.startsWith("gts_") || key.startsWith("gtt_")) && key.length > 4) {
    return { kind: "ok", key };
  }
  const other = OTHER_KEYS[key.slice(0, 4)];
  const what = other
    ? `This is ${other}`
    : "This isn't a Graytower server key: server keys start with gts_. The write key from the browser tracking snippet doesn't work on the server API";
  return {
    kind: "invalid",
    error: new AuthError(
      `${what}. ${option} needs ${wanted}: create one in Website → Settings → Developer → Server API keys.`,
      { code: "invalid_api_key" },
    ),
  };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function checkBaseUrl(raw: string, allowInsecureHttp: boolean): string | ValidationError {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalidConfig(`baseUrl must be an absolute URL, such as ${DEFAULTS.baseUrl}.`);
  }
  if (url.search || url.hash || url.username || url.password) {
    return invalidConfig("baseUrl can't have a query, a fragment, or credentials.");
  }
  if (url.protocol === "http:") {
    if (!LOCAL_HOSTS.has(url.hostname) && !allowInsecureHttp) {
      return invalidConfig(
        "baseUrl must use https://, so the key is never sent unencrypted. Plain http:// works for localhost, 127.0.0.1, and [::1]; set allowInsecureHttp: true to allow it elsewhere.",
      );
    }
  } else if (url.protocol !== "https:") {
    return invalidConfig("baseUrl must start with https://.");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function invalidConfig(message: string): ValidationError {
  return new ValidationError(message, { code: "invalid_config" });
}

function positive(
  errors: string[],
  name: string,
  value: number | undefined,
  fallback: number,
  min = 1,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
    errors.push(`${name} must be a number of at least ${min}`);
    return fallback;
  }
  return value;
}

export function resolveConfig(options: GraytowerOptions, platform: Platform): ResolvedConfig {
  const errors: string[] = [];
  const flushAt = Math.floor(positive(errors, "flushAt", options.flushAt, DEFAULTS.flushAt));
  const flushIntervalMs = positive(
    errors,
    "flushIntervalMs",
    options.flushIntervalMs,
    DEFAULTS.flushIntervalMs,
    0,
  );
  const maxQueueSize = Math.floor(
    positive(errors, "maxQueueSize", options.maxQueueSize, DEFAULTS.maxQueueSize),
  );
  const timeoutMs = positive(errors, "timeoutMs", options.timeoutMs, DEFAULTS.timeoutMs);
  const retry = options.retry ?? {};
  const maxQueuedRetryMs = positive(
    errors,
    "retry.maxQueuedRetryMs",
    retry.maxQueuedRetryMs,
    DEFAULTS.maxQueuedRetryMs,
    0,
  );
  const maxDirectAttempts = Math.floor(
    positive(
      errors,
      "retry.maxDirectAttempts",
      retry.maxDirectAttempts,
      DEFAULTS.maxDirectAttempts,
    ),
  );
  const maxDirectMs = positive(
    errors,
    "retry.maxDirectMs",
    retry.maxDirectMs,
    DEFAULTS.maxDirectMs,
  );

  const mode = options.flushMode ?? "auto";
  if (mode !== "auto" && mode !== "immediate" && mode !== "batched") {
    errors.push('flushMode must be "auto", "immediate", or "batched"');
  }
  const immediate = mode === "immediate" || (mode === "auto" && platform.immediateByDefault);

  if (options.fetch === undefined && typeof globalThis.fetch !== "function") {
    errors.push("this runtime has no global fetch; pass the fetch option");
  }

  let configError: ValidationError | undefined =
    errors.length > 0
      ? invalidConfig(`Invalid Graytower options: ${errors.join("; ")}.`)
      : undefined;

  let baseUrl: string = DEFAULTS.baseUrl;
  if (options.baseUrl !== undefined) {
    const checked = checkBaseUrl(String(options.baseUrl), options.allowInsecureHttp === true);
    if (typeof checked === "string") baseUrl = checked;
    else configError ??= checked;
  }

  return {
    eventsKey: checkKey(options.apiKey ?? platform.env(ENV.eventsKey), "events"),
    paymentsKey: checkKey(options.paymentsApiKey ?? platform.env(ENV.paymentsKey), "payments"),
    disabled: options.disabled === true,
    baseUrl,
    flushAt,
    flushIntervalMs,
    immediate,
    maxQueueSize,
    timeoutMs,
    maxQueuedRetryMs,
    maxDirectAttempts,
    maxDirectMs,
    configError,
  };
}
