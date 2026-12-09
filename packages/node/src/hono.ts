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
