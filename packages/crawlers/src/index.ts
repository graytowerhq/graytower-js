import { type CrawlerOptions, track } from "./core.js";

export type { CrawlerOptions } from "./core.js";

/** What `waitUntil` takes: Next.js's `NextFetchEvent`, a Workers `ExecutionContext`, Hono's `c.executionCtx`. */
export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

export interface TrackCrawlerOptions extends CrawlerOptions {
  /**
   * Keeps the function alive until the hit is sent. Pass it wherever the platform has one
   * (Next.js `proxy`/`middleware` event, Workers `ctx`): without it the hit may be cut off.
   */
  ctx?: WaitUntil | undefined;
  /** Your response, when you have it: its status is sent, so "Missing pages" can show 404s. */
  response?: { readonly status: number } | undefined;
  /** The crawler's IP, where the platform isn't detected (Vercel, Cloudflare and Netlify are). */
  clientIp?: string | null | undefined;
}

/**
 * Sends the request to Graytower if it could be from a crawler, AI fetcher or agent. Returns at
 * once and never throws; people's requests are never sent.
 *
 * ```ts
 * // proxy.ts (Next.js)
 * export function proxy(request: NextRequest, event: NextFetchEvent) {
 *   trackCrawler(request, { key: "<write key>", ctx: event });
 *   return NextResponse.next();
 * }
 * ```
 */
export function trackCrawler(request: Request, options: TrackCrawlerOptions): void {
  try {
    const sending = track(
      {
        method: request.method,
        url: new URL(request.url),
        header: (name) => request.headers.get(name),
        ip: options.clientIp ?? platformIp(request),
        status: options.response?.status,
      },
      options,
    );
    if (sending) options.ctx?.waitUntil(sending);
  } catch {}
}

/**
 * Wraps a Cloudflare Workers `fetch` handler: each response's status is sent with the hit, after
 * the response, through `ctx.waitUntil`. Options can be read from `env`.
 *
 * ```ts
 * export default {
 *   fetch: withCrawlerTracking(handler, (env) => ({ key: env.GRAYTOWER_WRITE_KEY })),
 * };
 * ```
 */
export function withCrawlerTracking<Env, Ctx extends WaitUntil>(
  handler: (request: Request, env: Env, ctx: Ctx) => Response | Promise<Response>,
  options: CrawlerOptions | ((env: Env) => CrawlerOptions),
): (request: Request, env: Env, ctx: Ctx) => Promise<Response> {
  return async (request, env, ctx) => {
    const response = await handler(request, env, ctx);
    try {
      const resolved = typeof options === "function" ? options(env) : options;
      trackCrawler(request, { ...resolved, ctx, response });
    } catch {}
    return response;
  };
}

/**
 * The client IP from the platform's own header, only on that platform, where a client can't
 * set it. Anywhere else no header is trusted and `clientIp` must be passed.
 */
function platformIp(request: Request): string | null | undefined {
  const global = globalThis as {
    navigator?: { userAgent?: string };
    process?: { env?: Record<string, string | undefined> };
  };
  if (global.navigator?.userAgent === "Cloudflare-Workers") {
    return request.headers.get("cf-connecting-ip");
  }
  try {
    // Reading process.env can throw in Deno without --allow-env.
    const env = global.process?.env;
    if (env?.VERCEL !== undefined) return request.headers.get("x-real-ip");
    if (env?.NETLIFY !== undefined) return request.headers.get("x-nf-client-connection-ip");
  } catch {}
  return undefined;
}
