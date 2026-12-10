/**
 * `@graytower/node/hono`: Hono middleware that sets `c.get("graytower")`, the client's methods
 * with the visitor ID already read from the request.
 *
 * ```ts
 * import { Graytower } from "@graytower/node";
 * import { graytowerMiddleware } from "@graytower/node/hono";
 *
 * const graytower = new Graytower();
 * const app = new Hono().use(graytowerMiddleware(graytower));
 *
 * app.post("/signup", (c) => {
 *   c.get("graytower").signup({ userId: user.id, email: user.email });
 *   return c.json({ ok: true });
 * });
 * ```
 *
 * On Cloudflare Workers, pass a function that creates the client for each request:
 * `graytowerMiddleware((c) => new Graytower({ apiKey: c.env.GRAYTOWER_SERVER_EVENT_KEY, ctx: c.executionCtx }))`.
 */
import type { Context, Env, MiddlewareHandler } from "hono";
import type { EventMap } from "./core/client.js";
import { type ClientSource, type GraytowerRequest, requestScope } from "./core/request.js";
import type { EventParams } from "./core/validate.js";
// The build imports it from the package ("@graytower/node/proxy"), so the app shares one copy.
import { createProxy, type ProxyOptions } from "./proxy.js";

export type {
  ClientLike,
  ClientSource,
  GraytowerRequest,
  RequestEventOptions,
  RequestIdentifyInput,
} from "./core/request.js";

/**
 * The variable the middleware sets. Add it to your app's `Variables` when you declare them
 * yourself: `new Hono<{ Variables: GraytowerVariables & MyVariables }>()`.
 */
export type GraytowerVariables<Events extends EventMap = Record<string, EventParams>> = {
  graytower: GraytowerRequest<Events>;
};

/**
 * Sets `c.get("graytower")` (also `c.var.graytower`) on every request. Pass your `Graytower`
 * client, or a function that returns the client for a request. Never throws.
 */
export function graytowerMiddleware<
  Events extends EventMap = Record<string, EventParams>,
  // biome-ignore lint/suspicious/noExplicitAny: Hono's own default Env.
  E extends Env = any,
>(
  client: ClientSource<Events, Context<E>>,
): MiddlewareHandler<{ Variables: GraytowerVariables<Events> }> {
  return async function graytower(c, next) {
    try {
      c.set("graytower", requestScope(client, c as unknown as Context<E>, c));
    } catch {}
    await next();
  };
}

/** Options for `graytowerProxy()`: those of `createProxy()`, with `clientIp` reading the Hono context. */
export interface HonoProxyOptions<E extends Env = Env> extends Omit<ProxyOptions, "clientIp"> {
  /**
   * The visitor's IP. Default: the connection's address on Node.js (@hono/node-server), Bun, and
   * Deno, and the platform's own header on Cloudflare Workers, Vercel, and Netlify. Behind your
   * own load balancer, read the header it sets.
   */
  clientIp?: ((c: Context<E>) => string | null | undefined) | undefined;
}

/**
 * The first-party proxy as Hono middleware: it answers the tracker's paths under the prefix and
 * passes everything else on. Mount it before anything that reads the request body. Never throws.
 *
 * ```ts
 * app.use(graytowerProxy({ prefix: "/_e" })); // reads GRAYTOWER_PROXY_SECRET
 * ```
 *
 * On Cloudflare Workers, pass the secret from the environment:
 * `app.use((c, next) => graytowerProxy({ prefix: "/_e", secret: c.env.GRAYTOWER_PROXY_SECRET })(c, next))`
 * creates a proxy per request; create it once if you can.
 */
export function graytowerProxy<
  // biome-ignore lint/suspicious/noExplicitAny: Hono's own default Env.
  E extends Env = any,
>(options: HonoProxyOptions<E> = {}): MiddlewareHandler<E> {
  const proxy = createProxy({ ...options, clientIp: undefined });
  return async function graytowerProxy(c, next) {
    if (!proxy.matches(c.req.raw)) return next();
    let clientIp: string | null | undefined;
    try {
      clientIp = options.clientIp ? options.clientIp(c) : connectionIp(c.env, c.req.raw);
    } catch {}
    return proxy(c.req.raw, { clientIp: clientIp ?? undefined });
  };
}

/**
 * The connection's address, where the runtime hands it to Hono as `c.env`: Node.js
 * (@hono/node-server's `incoming`), Bun (the server's `requestIP()`), Deno (`remoteAddr`).
 * Elsewhere `undefined`, and the proxy uses the platform's own header.
 */
function connectionIp(env: unknown, request: Request): string | undefined {
  if (!env || typeof env !== "object") return undefined;
  const e = env as {
    incoming?: { socket?: { remoteAddress?: unknown } };
    requestIP?: (request: Request) => { address?: unknown } | null;
    remoteAddr?: { hostname?: unknown };
  };
  const address =
    e.incoming?.socket?.remoteAddress ??
    (typeof e.requestIP === "function" ? e.requestIP(request)?.address : undefined) ??
    e.remoteAddr?.hostname;
  return typeof address === "string" ? address : undefined;
}
