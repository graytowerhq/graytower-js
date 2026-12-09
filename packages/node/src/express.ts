/**
 * `@graytower/node/express`: Express middleware that adds `req.graytower`, the client's methods
 * with the visitor ID already read from the request.
 *
 * ```ts
 * import { Graytower } from "@graytower/node";
 * import { graytowerMiddleware } from "@graytower/node/express";
 *
 * const graytower = new Graytower();
 * app.use(graytowerMiddleware(graytower));
 *
 * app.post("/signup", (req, res) => {
 *   req.graytower.signup({ userId: user.id, email: user.email });
 * });
 * ```
 *
 * Works with or without cookie-parser. Imports nothing from Express.
 */
import type { EventMap } from "./core/client.js";
import { type ClientSource, type GraytowerRequest, requestScope } from "./core/request.js";
import type { EventParams } from "./core/validate.js";
import type { RequestLike } from "./visitor.js";

export type {
  ClientLike,
  ClientSource,
  GraytowerRequest,
  RequestEventOptions,
  RequestIdentifyInput,
} from "./core/request.js";

/** The parts of an Express `req` the middleware uses. */
export type ExpressRequestLike = RequestLike;

/** An Express middleware: `(req, res, next) => void`. */
export type GraytowerExpressMiddleware = (
  req: ExpressRequestLike,
  res: unknown,
  next: (error?: unknown) => void,
) => void;

declare global {
  namespace Express {
    interface Request {
      /**
       * Graytower for this request, added by `graytowerMiddleware()` from `@graytower/node/express`.
       * For typed events: `req.graytower as GraytowerRequest<Events>`.
       */
      graytower: GraytowerRequest;
    }
  }
}

/**
 * Adds `req.graytower` to every request. Pass your `Graytower` client, or a function that
 * returns the client for a request. The middleware never throws and always calls `next()`.
 */
export function graytowerMiddleware<Events extends EventMap = Record<string, EventParams>>(
  client: ClientSource<Events, ExpressRequestLike>,
): GraytowerExpressMiddleware {
  return function graytower(req, _res, next) {
    try {
      (req as { graytower?: GraytowerRequest<Events> }).graytower = requestScope(client, req, req);
    } catch {}
    next();
  };
}
