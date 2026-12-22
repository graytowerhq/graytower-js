// Builds one crawler hit from the request's facts and sends it to Graytower. Never throws and
// never retries. Learns from the API's answers when to stop sending, because every request it
// sends costs an invocation even when Graytower refuses it.

import { acceptOf, isCandidate } from "./filter.js";
import { LIMITS, PATTERNS } from "./generated/contract.js";

declare const __SDK_VERSION__: string;

export const VERSION: string = __SDK_VERSION__;

export interface CrawlerOptions {
  /** The website's public write key: the `data-write-key` of its Graytower tracking script. */
  key: string;
  /** The website's crawler token (`gtc_…`), needed once "Reject requests without a token" is on. */
  token?: string | undefined;
  /**
   * The site's public origin, such as `"https://example.com"`, when the server sees another host
   * (behind a reverse proxy). Default: the request's own.
   */
  publicOrigin?: string | undefined;
  /** The `VERCEL_ENV` values to track on Vercel. Default `["production"]`: previews are skipped. */
  environments?: readonly string[] | undefined;
  /** Graytower's address. Default `https://graytower.app`. */
  baseUrl?: string | undefined;
}

/** One request, as each entry point reads it. */
export interface Facts {
  method: string;
  url: URL;
  header(name: string): string | null | undefined;
  ip?: string | null | undefined;
  status?: number | undefined;
}

/**
 * How long one hit may take. It's sent after the response (waitUntil), so no visitor waits for
 * it. It covers a cold start of the API plus its rebuild of a website's settings, which polls
 * for about 2 seconds while the database wakes; a shorter timeout loses exactly those hits.
 */
const TIMEOUT_MS = 5000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_STOPS = 1000;

/** Per process or isolate: when sending resumes, by key, and by key and hostname. */
const stops = new Map<string, number>();
const warned = new Set<string>();

/** Sends the hit if the request could be a crawler's. The promise settles when it's done, never rejecting. */
export function track(facts: Facts, options: CrawlerOptions): Promise<void> | undefined {
  try {
    if (!isCandidate({ ...facts, pathname: facts.url.pathname })) return undefined;
    if (!PATTERNS.key.test(options.key)) {
      warn(
        "key",
        "Crawler tracking is off: the key isn't a website write key (43 characters, the data-write-key of the tracking script).",
      );
      return undefined;
    }
    const vercelEnv = readEnv("VERCEL_ENV");
    if (vercelEnv && !(options.environments ?? ["production"]).includes(vercelEnv)) {
      return undefined;
    }
    // Vercel also serves each production deployment at a generated address, new every time. It's
    // never one of the website's domains, so Graytower would refuse the hit.
    if (
      vercelEnv === "production" &&
      !options.publicOrigin &&
      facts.url.hostname === readEnv("VERCEL_URL")
    ) {
      return undefined;
    }
    const url = options.publicOrigin ? atOrigin(options.publicOrigin, facts.url) : facts.url;
    const now = Date.now();
    if ((stops.get(options.key) ?? 0) > now) return undefined;
    if ((stops.get(`${options.key} ${url.hostname}`) ?? 0) > now) return undefined;
    const body = hitBody(facts, url, options.key);
    return body ? deliver(body, url.hostname, options).catch(() => {}) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The same path and query on another origin. Set as parts, not parsed from a string: a path
 * such as `//other.example/x` would otherwise become another host.
 */
export function atOrigin(origin: string, path: { pathname: string; search: string }): URL {
  const url = new URL(origin);
  url.pathname = path.pathname;
  url.search = path.search;
  return url;
}

/** The JSON body, within the API's limits, or undefined when the hit can't be sent. */
function hitBody(facts: Facts, url: URL, key: string): string | undefined {
  const location = url.origin + url.pathname;
  if (location.length > LIMITS.url) return undefined;
  const hit: Record<string, unknown> = {
    key,
    url: location,
    method: facts.method,
    userAgent: (facts.header("user-agent") ?? "").slice(0, LIMITS.userAgent),
    accept: acceptOf(facts.header("accept")),
  };
  const ip = cleanIp(facts.ip);
  if (ip) hit.ip = ip;
  const status = facts.status;
  if (Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599) {
    hit.status = status;
  }
  const agent = facts.header("signature-agent");
  const input = facts.header("signature-input");
  const signature = facts.header("signature");
  if (
    agent &&
    input &&
    signature &&
    agent.length <= LIMITS.signatureAgent &&
    input.length <= LIMITS.signatureInput &&
    signature.length <= LIMITS.signature
  ) {
    // The full URL, query included, from the same origin as `url`: a signature can cover it.
    const targetUri = location + url.search;
    hit.signature =
      targetUri.length <= LIMITS.targetUri
        ? { agent, input, signature, targetUri }
        : { agent, input, signature };
  }
  let body = JSON.stringify(hit);
  if (new TextEncoder().encode(body).length > LIMITS.bodyBytes) {
    delete hit.signature;
    body = JSON.stringify(hit);
    if (new TextEncoder().encode(body).length > LIMITS.bodyBytes) return undefined;
  }
  return body;
}

/**
 * The address as the API accepts it: without brackets or a port, IPv4-mapped IPv6 as IPv4.
 * Anything else (a zone, a list, garbage) is left out: the hit is still sent.
 */
export function cleanIp(value: string | null | undefined): string | undefined {
  let ip = value?.trim();
  if (!ip) return undefined;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) ip = bracketed[1] as string;
  else if (/^[\d.]+:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(":"));
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) ip = mapped[1] as string;
  return PATTERNS.ipv4.test(ip) || PATTERNS.ipv6.test(ip) ? ip : undefined;
}

async function deliver(body: string, hostname: string, options: CrawlerOptions): Promise<void> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": `@graytower/crawlers/${VERSION}`,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const base = (options.baseUrl ?? "https://graytower.app").replace(/\/+$/, "");
  const response = await fetch(`${base}/api/v1/crawler-hits`, {
    method: "POST",
    headers,
    body,
    // Never follow a redirect; "manual" is the mode every runtime supports.
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 202) {
    await response.body?.cancel();
    return;
  }
  const error = await response.json().then(
    (json: { error?: ApiError }) => json?.error,
    () => undefined,
  );
  handleRefusal(response, error, options.key, hostname);
}

interface ApiError {
  code?: unknown;
  message?: unknown;
  retryAfter?: unknown;
  details?: unknown;
}

function handleRefusal(
  response: Response,
  error: ApiError | undefined,
  key: string,
  hostname: string,
): void {
  const { status } = response;
  const code = typeof error?.code === "string" ? error.code : `HTTP ${status}`;
  const message = typeof error?.message === "string" ? ` ${error.message}` : "";
  if (status === 429) {
    const seconds =
      positive(error?.retryAfter) ?? positive(Number(response.headers.get("retry-after")));
    const until = Date.now() + (seconds === undefined ? HOUR_MS : seconds * 1000);
    stop(key, until);
    warn(
      code,
      `Crawler hits are paused until ${new Date(until).toISOString()} (${code}).${message}`,
    );
  } else if (code === "plan_required") {
    stop(key, Date.now() + DAY_MS);
    warn(code, `Crawler hits aren't sent: ${code}.${message} Retrying in 24 hours.`);
  } else if (
    status === 400 &&
    Array.isArray(error?.details) &&
    error.details.some((detail) => detail?.issue === "hostname_not_registered")
  ) {
    stop(`${key} ${hostname}`, Date.now() + HOUR_MS);
    warn(
      `${code} ${hostname}`,
      `Crawler hits for ${hostname} aren't sent.${message} Retrying in an hour.`,
    );
  } else if (status === 400 || status === 401 || status === 403 || status === 413) {
    stop(key, Date.now() + HOUR_MS);
    warn(code, `Crawler hits aren't sent: ${code}.${message} Retrying in an hour.`);
  }
  // 5xx, a redirect or anything else: this hit is dropped, the next one is sent.
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function stop(id: string, until: number): void {
  if (stops.size >= MAX_STOPS) stops.clear();
  stops.set(id, until);
}

/** Logs each problem once per process or isolate. */
function warn(id: string, message: string): void {
  if (warned.has(id) || warned.size >= MAX_STOPS) return;
  warned.add(id);
  console.warn(`[graytower] ${message}`);
}

/** Reads an environment variable where the runtime has `process`. Never throws (Deno permissions). */
function readEnv(name: string): string | undefined {
  try {
    const value = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env?.[name];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
