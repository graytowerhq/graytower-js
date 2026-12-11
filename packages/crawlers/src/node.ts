// Node.js request/response pairs: Express and Connect middleware, Fastify's onResponse hook, and
// plain node:http. The hit is sent after the response, with its status.

import { atOrigin, type CrawlerOptions, type Facts, track } from "./core.js";
import { isCandidate } from "./filter.js";

export type { CrawlerOptions } from "./core.js";

/** The parts of a Node.js `IncomingMessage` (or an Express `req`) that are read. */
export interface NodeRequest {
  readonly method?: string | undefined;
  readonly url?: string | undefined;
  /** Express: the URL before mounting stripped a prefix. */
  readonly originalUrl?: string | undefined;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** Express: the socket address, or what `trust proxy` allows. */
  readonly ip?: string | undefined;
  readonly socket?:
    | { readonly remoteAddress?: string | undefined; readonly encrypted?: boolean | undefined }
    | undefined;
}

/** The parts of a Node.js `ServerResponse` that are read. */
export interface NodeResponse {
  readonly statusCode: number;
  readonly writableFinished?: boolean | undefined;
  once(event: "finish", listener: () => void): unknown;
}

export interface NodeCrawlerOptions extends CrawlerOptions {
  /** The crawler's IP. Default: Express's `req.ip`, else the socket address. */
  clientIp?: string | null | undefined;
}

/**
 * Sends the request to Graytower, once the response is finished, if it could be from a crawler.
 * Returns at once and never throws.
 *
 * ```ts
 * // Fastify
 * app.addHook("onResponse", async (request, reply) => {
 *   trackNodeCrawler(request.raw, reply.raw, { key: "<write key>", clientIp: request.ip });
 * });
 * ```
 */
export function trackNodeCrawler(
  req: NodeRequest,
  res: NodeResponse,
  options: NodeCrawlerOptions,
): void {
  try {
    const header = (name: string) => {
      const value = req.headers[name];
      return typeof value === "string" ? value : value?.join(", ");
    };
    const host = header("host");
    if (!host && !options.publicOrigin) return;
    const method = req.method ?? "GET";
    const protocol = req.socket?.encrypted ? "https" : protocolOf(header);
    const target = req.originalUrl ?? req.url ?? "/";
    const query = target.indexOf("?");
    const url = atOrigin(`${protocol}://${host ?? "localhost"}`, {
      pathname: query === -1 ? target : target.slice(0, query),
      search: query === -1 ? "" : target.slice(query),
    });
    // The cheap check first, so people's requests add no listener.
    if (!isCandidate({ method, pathname: url.pathname, header })) return;
    const facts: Facts = {
      method,
      url,
      header,
      ip: options.clientIp ?? req.ip ?? req.socket?.remoteAddress,
    };
    const send = () => {
      track({ ...facts, status: res.statusCode }, options);
    };
    if (res.writableFinished) send();
    else res.once("finish", send);
  } catch {}
}

/**
 * Express and Connect middleware.
 *
 * ```ts
 * app.use(crawlerMiddleware({ key: "<write key>" }));
 * ```
 */
export function crawlerMiddleware(
  options: CrawlerOptions,
): (req: NodeRequest, res: NodeResponse, next: () => void) => void {
  return (req, res, next) => {
    trackNodeCrawler(req, res, options);
    next();
  };
}

/** Only the hostname and path reach Graytower, so a spoofed protocol header changes nothing. */
function protocolOf(header: (name: string) => string | undefined): "http" | "https" {
  const forwarded = header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return forwarded === "https" ? "https" : "http";
}
