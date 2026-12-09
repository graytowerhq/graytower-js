/**
 * `@graytower/node/visitor`: read the visitor's Graytower ID (the `_gt_id` cookie) on the server,
 * and carry it in links to your other domains.
 *
 * ```ts
 * import { crossDomainUrl, getVisitorId } from "@graytower/node/visitor";
 *
 * const visitorId = getVisitorId(request); // Request, Express req, Hono c, Fastify request…
 * const url = crossDomainUrl("https://checkout.example.net/pay", { visitorId });
 * ```
 *
 * No dependencies and no runtime-specific code: the same module runs in Node.js, Bun, Deno,
 * Edge runtimes, and Cloudflare Workers.
 */
import { PATTERNS } from "./generated/contract.js";

/** The cookie the Graytower script sets for each visitor. */
export const VISITOR_COOKIE = "_gt_id";

/** Something with `get(name)` that returns a header value: a Web `Headers` object. */
export interface HeadersLike {
  get(name: string): string | null | undefined;
}

/**
 * A parsed cookie store with `get(name)`: Next.js `cookies()` and `NextRequest.cookies` (which
 * return `{ value }`), SvelteKit `cookies` (which returns the string).
 */
export interface CookieStoreLike {
  get(name: string): { readonly value: string } | string | undefined;
}

/** Parsed cookies as a plain object: Express `req.cookies` (cookie-parser), Fastify `request.cookies`. */
export interface CookieRecordLike {
  readonly [name: string]: unknown;
}

/** Node-style headers as a plain object: Express `req.headers`, Fastify `request.headers`. */
export interface HeaderRecordLike {
  readonly cookie?: string | readonly string[] | undefined;
}

/** A request: a Web `Request`, `NextRequest`, Express `req`, or Fastify `request`. */
export interface RequestLike {
  readonly headers: HeadersLike | HeaderRecordLike;
  readonly cookies?: CookieStoreLike | CookieRecordLike | undefined;
}

/** A Hono request (`c.req`): the Web Request as `raw`, and a `header()` reader. */
export interface HonoRequestLike {
  readonly raw?: RequestLike;
  header?(name: string): string | undefined;
}

/** A Hono context (`c`), or anything else whose `req` is a request. */
export interface ContextLike {
  readonly req: RequestLike | HonoRequestLike;
}

/**
 * Where `getVisitorId()` can read the cookie from: a request, a framework context, a cookie
 * store, a `Headers` object, or a raw `Cookie` header string.
 */
export type VisitorIdSource =
  | RequestLike
  | ContextLike
  | CookieStoreLike
  | HeadersLike
  | string
  | null
  | undefined;

/**
 * The visitor's Graytower ID: the value of the `_gt_id` cookie the Graytower script sets.
 * Pass it as `anonymousId` to `track()` and `send()`, and as `visitorId` to
 * `payments.attribute()`, so server actions join the visitor's journey.
 *
 * Accepts a Web `Request` (also `NextRequest`, Remix, SvelteKit, Workers), the Next.js
 * `cookies()` store (`getVisitorId(await cookies())`), an Express `req`, a Hono context `c`, a
 * Fastify `request`, a `Headers` object, or a raw `Cookie` header string.
 *
 * Returns `undefined`, never a made-up ID, when the cookie is missing or isn't a valid visitor
 * ID: for example on cookieless websites, which don't set the cookie. Never throws.
 */
export function getVisitorId(source: VisitorIdSource): string | undefined {
  try {
    return fromSource(source, 0);
  } catch {
    return undefined;
  }
}

/** The anonymous ID the API reserves for cookieless traffic. Never a real visitor. */
const COOKIELESS_ID = "00000000-0000-4000-8000-000000000000";

/** A cookie value the API accepts as a visitor ID, or undefined. */
function valid(value: unknown): string | undefined {
  return typeof value === "string" && value !== COOKIELESS_ID && PATTERNS.visitorId.test(value)
    ? value
    : undefined;
}

function fromSource(source: unknown, depth: number): string | undefined {
  if (typeof source === "string") return fromCookieHeader(source);
  if (!source || typeof source !== "object" || depth > 3) return undefined;
  const value = source as Record<string, unknown>;

  // Parsed cookies first (Express with cookie-parser, Fastify with @fastify/cookie, NextRequest),
  // then the raw Cookie header.
  if ("cookies" in value && value.cookies && typeof value.cookies === "object") {
    const found = fromCookies(value.cookies);
    if (found) return found;
  }
  if ("headers" in value && value.headers && typeof value.headers === "object") {
    return fromHeaders(value.headers);
  }
  // A Hono context: c.req.raw is the Web Request; c.req.header() reads a header.
  if ("req" in value && value.req && typeof value.req === "object") {
    const req = value.req as Record<string, unknown>;
    if (req.raw && typeof req.raw === "object") return fromSource(req.raw, depth + 1);
    if (typeof req.header === "function") {
      const header = (req.header as (name: string) => unknown)("cookie");
      return typeof header === "string" ? fromCookieHeader(header) : undefined;
    }
    return fromSource(req, depth + 1);
  }
  // A cookie store (Next.js cookies()) or a Headers object: both have get().
  if (typeof value.get === "function") return fromCookies(value) ?? fromHeaders(value);
  return undefined;
}

function fromCookies(cookies: object): string | undefined {
  const store = cookies as Record<string, unknown>;
  if (typeof store.get === "function") {
    const cookie = (store.get as (name: string) => unknown)(VISITOR_COOKIE);
    if (cookie && typeof cookie === "object") return valid((cookie as { value?: unknown }).value);
    return valid(cookie);
  }
  return valid(store[VISITOR_COOKIE]);
}

function fromHeaders(headers: object): string | undefined {
  const record = headers as Record<string, unknown>;
  const header =
    typeof record.get === "function"
      ? (record.get as (name: string) => unknown)("cookie")
      : record.cookie;
  if (typeof header === "string") return fromCookieHeader(header);
  if (Array.isArray(header)) return fromCookieHeader(header.join("; "));
  return undefined;
}

/** The first valid `_gt_id` in a Cookie header. A cookie can appear twice (two domains or paths). */
function fromCookieHeader(header: string): string | undefined {
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== VISITOR_COOKIE) continue;
    let raw = part.slice(eq + 1).trim();
    if (raw.length > 1 && raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      continue;
    }
    const found = valid(decoded);
    if (found) return found;
  }
  return undefined;
}

/** The query parameter that carries the visitor ID to another root domain. */
export const VISITOR_PARAM = "_gt_vid";

/**
 * Every parameter the Graytower script reads from a cross-domain link: the visitor ID, then the
 * session it continues. A server-built link carries only the visitor ID, so the rest are removed.
 */
const LINK_PARAMS: ReadonlySet<string> = new Set([
  VISITOR_PARAM,
  "_gt_sid",
  "_gt_sst",
  "_gt_sn",
  "_gt_fs",
  "_gt_sa",
]);

/** Options for `crossDomainUrl()`. */
export interface CrossDomainUrlOptions {
  /** The visitor's Graytower ID, from `getVisitorId()`. */
  readonly visitorId: string | null | undefined;
}

/**
 * A link to another of the website's root domains that keeps the same visitor, as the Graytower
 * script does for clicked links: it adds `_gt_vid=<visitorId>` to the query. On arrival, the
 * script on the destination adopts the visitor ID and removes the parameter from the address bar.
 * Use it for redirects and links built on the server, for example to a checkout on another domain.
 *
 * The destination must be a root registered on the same website, with the Graytower script
 * installed. The link keeps the person, not the session: the visit there starts a new session.
 *
 * Other query parameters, their encoding, and the fragment are kept; Graytower parameters already
 * in the URL are replaced. Returns the URL unchanged, as a string, when the visitor ID is missing
 * or invalid (as on cookieless websites) or the URL isn't an absolute `http:` or `https:` URL.
 * Never throws.
 */
export function crossDomainUrl(url: string | URL, options: CrossDomainUrlOptions): string {
  let original: string;
  try {
    original = String(url);
  } catch {
    return "";
  }
  try {
    const visitorId = valid(options?.visitorId);
    if (!visitorId) return original;
    const target = new URL(original);
    if (target.protocol !== "http:" && target.protocol !== "https:") return original;
    // Edit the raw query so the other parameters keep their exact encoding.
    const kept = target.search
      .slice(1)
      .split("&")
      .filter((part) => part !== "" && !LINK_PARAMS.has(paramName(part)));
    kept.push(`${VISITOR_PARAM}=${visitorId}`);
    target.search = kept.join("&");
    return target.href;
  } catch {
    return original;
  }
}

/** The decoded name of one `name=value` query part. */
function paramName(part: string): string {
  const eq = part.indexOf("=");
  const name = (eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, " ");
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
