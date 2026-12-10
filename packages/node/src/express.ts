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
 *
 * `graytowerProxy()` serves the Graytower tracker from your own domain (the first-party proxy):
 *
 * ```ts
 * import { graytowerProxy } from "@graytower/node/express";
 *
 * app.use(graytowerProxy({ prefix: "/_e" })); // before express.json(); reads GRAYTOWER_PROXY_SECRET
 * ```
 */
import type { EventMap } from "./core/client.js";
import {
  type NodeBodyStream,
  type NodeHeaders,
  nodeResponse,
  parsedBody,
  readBody,
  webHeaders,
} from "./core/node-http.js";
import { type ClientSource, type GraytowerRequest, requestScope } from "./core/request.js";
import type { EventParams } from "./core/validate.js";
// The build imports it from the package ("@graytower/node/proxy"), so the app shares one copy.
import { createProxy, type ProxyOptions } from "./proxy.js";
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

/** The parts of an Express `req` the proxy reads. */
export interface ExpressProxyRequest extends NodeBodyStream {
  readonly method?: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly url?: string | undefined;
  readonly headers: NodeHeaders;
  /** The client's IP: the socket address, or what `trust proxy` allows. */
  readonly ip?: string | undefined;
  readonly socket?: { readonly remoteAddress?: string | undefined } | undefined;
  readonly body?: unknown;
  readonly readableEnded?: boolean | undefined;
}

/** The parts of an Express `res` the proxy writes. */
export interface ExpressProxyResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: Uint8Array): unknown;
}

/** Options for `graytowerProxy()`: those of `createProxy()`, with `clientIp` reading the Express `req`. */
export interface ExpressProxyOptions extends Omit<ProxyOptions, "clientIp"> {
  /**
   * The visitor's IP. Default `req.ip`: the socket address, or, when you set Express's
   * `trust proxy`, the address your load balancer reports. Never a header the browser sets.
   */
  clientIp?: ((req: ExpressProxyRequest) => string | null | undefined) | undefined;
}

/**
 * The first-party proxy as Express middleware: it answers the tracker's paths under the prefix
 * and passes everything else on with `next()`. Mount it before `express.json()`, so it reads the
 * body as the browser sent it. Never throws.
 */
export function graytowerProxy(
  options: ExpressProxyOptions = {},
): (req: ExpressProxyRequest, res: ExpressProxyResponse, next: (error?: unknown) => void) => void {
  const proxy = createProxy({ ...options, clientIp: undefined });
  const logger = options.logger ?? console;
  let warned = false;

  const handle = async (req: ExpressProxyRequest, res: ExpressProxyResponse, url: string) => {
    const method = req.method ?? "GET";
    let body: Uint8Array | undefined;
    if (method === "POST") {
      // A body parser that ran first has read the stream: use what it kept.
      const consumed = req.readableEnded || (req as { _body?: unknown })._body === true;
      body = consumed ? parsedBody(req.body) : await readBody(req);
      if (
        consumed &&
        req.body !== null &&
        typeof req.body === "object" &&
        !(req.body instanceof Uint8Array) &&
        !warned
      ) {
        warned = true;
        try {
          logger.warn(
            "[graytower] graytowerProxy() runs after express.json(): mount it before your body parsers, so it forwards the body as the browser sent it.",
          );
        } catch {}
      }
    }
    const clientIp = options.clientIp
      ? options.clientIp(req)
      : (req.ip ?? req.socket?.remoteAddress);
    const response = await proxy(
      new Request(url, {
        method,
        headers: webHeaders(req.headers),
        body: (body as BodyInit | undefined) ?? null,
      }),
      { clientIp: clientIp ?? undefined },
    );
    const out = await nodeResponse(response);
    res.statusCode = out.status;
    for (const [name, value] of out.headers) res.setHeader(name, value);
    res.end(method === "HEAD" ? undefined : out.body);
  };

  return function graytowerProxy(req, res, next) {
    let url: string;
    try {
      const host = req.headers.host;
      url = `http://${typeof host === "string" && host ? host : "localhost"}${req.originalUrl ?? req.url ?? "/"}`;
      if (!proxy.matches(url)) return next();
    } catch {
      return next();
    }
    handle(req, res, url).catch(() => {
      try {
        res.statusCode = 502;
        res.end();
      } catch {}
    });
  };
}
