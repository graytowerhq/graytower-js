/**
 * `@graytower/node/proxy`: serve the Graytower tracker from your own domain, through your own
 * server, so fewer ad blockers stop it.
 *
 * ```ts
 * import { createProxy } from "@graytower/node/proxy";
 *
 * const proxy = createProxy(); // reads GRAYTOWER_PROXY_SECRET
 * // Mount it at a neutral prefix, such as /_e: it answers /_e/js/script.js, /_e/api/collect, …
 * export default { fetch: (request) => proxy(request) };
 * ```
 *
 * The handler forwards only the tracker's own paths (`<prefix>/js/*.js` and `<prefix>/api/*`),
 * adds the website's proxy secret and the visitor's IP (taken from the platform, never from a
 * header the browser sent), and never throws: a misconfiguration is logged, never a crash.
 * One Web-standard function: Node.js 20+, Bun, Deno, Vercel, Netlify, Cloudflare Workers.
 */
import type { Logger } from "./core/config.js";
import type { FetchLike } from "./core/transport.js";
import { readEnv } from "./env.js";

/** The paths a proxy forwards, below its prefix, and how. Mirrors Graytower's `proxy-paths.ts`. */
export const PROXY_PATHS: Readonly<
  Record<string, { readonly methods: readonly string[]; readonly cacheable: boolean }>
> = {
  "/js/script.js": { methods: ["GET", "HEAD"], cacheable: true },
  "/js/script.cookieless.js": { methods: ["GET", "HEAD"], cacheable: true },
  "/js/stripe.js": { methods: ["GET", "HEAD"], cacheable: true },
  "/api/collect": { methods: ["POST", "OPTIONS"], cacheable: false },
  "/api/stripe/attribution": { methods: ["POST", "OPTIONS"], cacheable: false },
};

/** The visitor's location, as the proxy's platform reports it. */
export interface ProxyGeo {
  /** ISO 3166-1 alpha-2 country code, such as `"DE"`. */
  country?: string | undefined;
  /** ISO 3166-2 region code, without the country, such as `"BE"`. */
  region?: string | undefined;
  /** City name, plain or percent-encoded. */
  city?: string | undefined;
}

/** What the server knows about the request that the `Request` object can't carry. */
export interface ProxyRequestInfo {
  /**
   * The visitor's IP address from a source you trust: the socket address, or a header your own
   * load balancer sets. Overrides the platform detection.
   */
  clientIp?: string | undefined;
  /** The visitor's location, when your platform provides one. Overrides the platform detection. */
  geo?: ProxyGeo | undefined;
}

export interface ProxyOptions {
  /** The website's proxy secret (`gtp_…`), from Developer settings. Defaults to `GRAYTOWER_PROXY_SECRET`. */
  secret?: string | undefined;
  /**
   * The path the proxy is mounted at, such as `"/_e"`. Pick a neutral name: avoid `analytics`,
   * `stats`, `track`, and `graytower`, which blockers look for. Default: any prefix, so the
   * handler answers wherever your router mounts it.
   */
  prefix?: string | undefined;
  /** Where the tracker is served from. Default `https://graytower.app`. */
  baseUrl?: string | undefined;
  /**
   * Reads the visitor's IP from the request, for platforms the proxy doesn't detect (behind your
   * own load balancer, for example). Return `undefined` when there is none you trust.
   */
  clientIp?: ((request: Request) => string | null | undefined) | undefined;
  /** Time limit for one forwarded request. Default 10000 ms. */
  timeoutMs?: number | undefined;
  /** Default `console`. */
  logger?: Logger | undefined;
  /** Default: the global `fetch`. */
  fetch?: FetchLike | undefined;
}

/** The proxy: a Web-standard handler. Never throws. */
export interface ProxyHandler {
  /**
   * Handles one request. The second argument may carry other properties, which are ignored, so
   * the handler can be exported as a Next.js route handler (Next passes `{ params }` there).
   */
  (request: Request, info?: ProxyRequestInfo & Record<string, unknown>): Promise<Response>;
  /** Whether the handler forwards this request's path (any method). */
  matches(request: Request | URL | string): boolean;
}

/** The `X-Graytower-*` headers of the proxy contract. */
const HEADER = {
  secret: "x-graytower-proxy-secret",
  clientIp: "x-graytower-client-ip",
  country: "x-graytower-client-country",
  region: "x-graytower-client-region",
  city: "x-graytower-client-city",
  status: "x-graytower-proxy",
};
const SECRET_PATTERN = /^gtp_[A-Za-z0-9_-]{43}$/;
/** The collector refuses bodies over 256 KB; refuse them here without forwarding. */
const MAX_BODY_BYTES = 256 * 1024;
/** Request headers forwarded to Graytower. Cookies and credentials never are. */
const FORWARD_REQUEST = [
  "accept",
  "accept-language",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "origin",
  "referer",
  "user-agent",
];
/** Response headers returned to the browser. The body is already decoded, so no content-encoding. */
const FORWARD_RESPONSE = [
  "access-control-allow-headers",
  "access-control-allow-methods",
  "access-control-allow-origin",
  "access-control-max-age",
  "cache-control",
  "content-type",
  "etag",
  "last-modified",
  "retry-after",
  "vary",
];
const WARN_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Creates the proxy handler. Call it once, at startup, and pass it every request under the
 * prefix: it answers the tracker's paths and returns 404 for anything else.
 */
export function createProxy(options: ProxyOptions = {}): ProxyHandler {
  const logger = options.logger ?? console;
  const lastWarned = new Map<string, number>();
  const warn = (code: string, level: "warn" | "error", message: string) => {
    const now = Date.now();
    if (now - (lastWarned.get(code) ?? -Infinity) < WARN_INTERVAL_MS) return;
    lastWarned.set(code, now);
    try {
      logger[level](message);
    } catch {}
  };

  const base = (options.baseUrl ?? "https://graytower.app").replace(/\/+$/, "");
  const prefix = options.prefix ? `/${options.prefix.replace(/^\/+|\/+$/g, "")}` : undefined;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchImpl: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init as RequestInit));

  const configured = (options.secret ?? readEnv("GRAYTOWER_PROXY_SECRET"))?.trim();
  const secret = configured && SECRET_PATTERN.test(configured) ? configured : undefined;

  /** The path below the prefix, if it's one the proxy forwards. */
  const route = (pathname: string): string | undefined => {
    for (const path of Object.keys(PROXY_PATHS)) {
      if (!pathname.endsWith(path)) continue;
      const mount = pathname.slice(0, -path.length);
      if (prefix === undefined || mount === prefix) return path;
    }
    return undefined;
  };

  const handler = async (request: Request, info: ProxyRequestInfo = {}): Promise<Response> => {
    try {
      const url = new URL(request.url);
      const path = route(url.pathname);
      if (!path) return new Response("Not found", { status: 404 });
      const { methods, cacheable } = PROXY_PATHS[path] as (typeof PROXY_PATHS)[string];
      if (!methods.includes(request.method)) {
        return new Response(null, { status: 405, headers: { allow: methods.join(", ") } });
      }

      if (!secret) {
        warn(
          "secret",
          "error",
          configured
            ? "[graytower] The proxy secret isn't a gtp_ secret: requests are forwarded without it, so Graytower counts every visitor at the proxy's IP. Copy it again from Developer settings."
            : "[graytower] No proxy secret: set GRAYTOWER_PROXY_SECRET (from Developer settings) or pass secret. Requests are forwarded without it, so Graytower counts every visitor at the proxy's IP.",
        );
      }

      const headers = new Headers();
      for (const name of FORWARD_REQUEST) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      if (secret && request.method === "POST") {
        const ip = validIp(info.clientIp ?? options.clientIp?.(request) ?? platformIp(request));
        if (ip) {
          headers.set(HEADER.secret, secret);
          headers.set(HEADER.clientIp, ip);
          const geo = info.geo ?? platformGeo(request);
          setGeo(headers, HEADER.country, geo?.country, /^[A-Za-z]{2}$/);
          setGeo(headers, HEADER.region, geo?.region, /^[A-Za-z0-9]{1,3}$/);
          setGeo(headers, HEADER.city, geo?.city && encodeCity(geo.city), /^[\x21-\x7e]{1,360}$/);
        } else {
          warn(
            "ip",
            "error",
            "[graytower] The proxy can't tell the visitor's IP on this platform: pass { clientIp } to the handler, or the clientIp option. Requests are forwarded without it.",
          );
        }
      }

      let body: ArrayBuffer | undefined;
      if (request.method === "POST") {
        const length = Number(request.headers.get("content-length") ?? 0);
        if (length > MAX_BODY_BYTES) return new Response(null, { status: 413 });
        body = await request.arrayBuffer();
        if (body.byteLength > MAX_BODY_BYTES) return new Response(null, { status: 413 });
      }

      const upstream = await withTimeout(timeoutMs, (signal) =>
        fetchImpl(`${base}${path}${url.search}`, {
          method: request.method,
          headers,
          body,
          redirect: "manual",
          signal,
        } as never),
      );

      if (upstream.headers.get(HEADER.status) === "untrusted") {
        warn(
          "untrusted",
          "warn",
          "[graytower] Graytower didn't accept the proxy secret, so visitors are counted at the proxy's IP. Check GRAYTOWER_PROXY_SECRET against Developer settings (revoked or from another website?).",
        );
      }

      const out = new Headers();
      for (const name of FORWARD_RESPONSE) {
        const value = upstream.headers.get(name);
        if (value !== null) out.set(name, value);
      }
      if (!cacheable) out.set("cache-control", "no-store");
      const noBody = request.method === "HEAD" || [204, 304].includes(upstream.status);
      return new Response(noBody ? null : await upstream.arrayBuffer(), {
        status: upstream.status,
        headers: out,
      });
    } catch {
      warn("upstream", "warn", "[graytower] The proxy couldn't reach Graytower.");
      return new Response(null, { status: 502, headers: { "cache-control": "no-store" } });
    }
  };

  return Object.assign(handler, {
    matches(target: Request | URL | string) {
      try {
        const href =
          typeof target === "string" ? target : "url" in target ? target.url : target.href;
        return route(new URL(href, "http://localhost").pathname) !== undefined;
      } catch {
        return false;
      }
    },
  });
}

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** True when running somewhere that sets this header itself and overwrites a client's copy. */
function onPlatform(name: "workers" | "vercel" | "netlify"): boolean {
  if (name === "workers") {
    return (
      (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ===
      "Cloudflare-Workers"
    );
  }
  return readEnv(name === "vercel" ? "VERCEL" : "NETLIFY") !== undefined;
}

/**
 * The visitor's IP from the platform's own header: only on that platform, where a browser
 * can't set it. Anywhere else there's no header to trust, and the caller must pass one.
 */
function platformIp(request: Request): string | null | undefined {
  if (onPlatform("workers")) return request.headers.get("cf-connecting-ip");
  if (onPlatform("vercel")) return request.headers.get("x-real-ip");
  if (onPlatform("netlify")) return request.headers.get("x-nf-client-connection-ip");
  return undefined;
}

function platformGeo(request: Request): ProxyGeo | undefined {
  if (onPlatform("workers")) {
    const cf = (request as { cf?: { country?: string; regionCode?: string; city?: string } }).cf;
    return { country: cf?.country, region: cf?.regionCode, city: cf?.city };
  }
  if (onPlatform("vercel")) {
    const header = (name: string) => request.headers.get(name) ?? undefined;
    return {
      country: header("x-vercel-ip-country"),
      region: header("x-vercel-ip-country-region"),
      city: header("x-vercel-ip-city"),
    };
  }
  return undefined;
}

/** One IPv4 or IPv6 address, as the collector accepts it; anything else is dropped. */
function validIp(value: string | null | undefined): string | undefined {
  const ip = value?.trim().replace(/^\[(.*)\]$/, "$1");
  return ip && (isIPv4(ip) || isIPv6(ip)) ? ip : undefined;
}

function isIPv4(ip: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split(".").every((part) => Number(part) <= 255);
}

/** Eight hex groups, or fewer with one `::`; the last two may be written as IPv4. */
function isIPv6(ip: string): boolean {
  const halves = ip.split("::");
  if (halves.length > 2) return false;
  const groups = halves.flatMap((half) => (half ? half.split(":") : []));
  let count = groups.length;
  if (groups[count - 1]?.includes(".")) {
    if (!isIPv4(groups.pop() as string)) return false;
    count++;
  }
  if (!groups.every((group) => /^[0-9A-Fa-f]{1,4}$/.test(group))) return false;
  return halves.length === 2 ? count < 8 : count === 8;
}

/** Header values must be ASCII: percent-encode a city name unless the platform already did. */
function encodeCity(city: string): string {
  return /%[0-9A-Fa-f]{2}/.test(city) ? city : encodeURIComponent(city);
}

function setGeo(headers: Headers, name: string, value: string | undefined, pattern: RegExp) {
  const trimmed = value?.trim();
  if (trimmed && pattern.test(trimmed)) headers.set(name, trimmed);
}
