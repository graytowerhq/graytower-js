/**
 * `@graytower/node/fastify`: a Fastify plugin that adds `request.graytower`, the client's methods
 * with the visitor ID already read from the request.
 *
 * ```ts
 * import { Graytower } from "@graytower/node";
 * import { graytowerPlugin } from "@graytower/node/fastify";
 *
 * const graytower = new Graytower();
 * await app.register(graytowerPlugin(graytower));
 *
 * app.post("/signup", async (request) => {
 *   request.graytower.signup({ userId: user.id, email: user.email });
 * });
 * ```
 *
 * The plugin isn't encapsulated (as with `fastify-plugin`): registered at the root, it adds
 * `request.graytower` to every route, child plugins included. Imports nothing from Fastify at
 * runtime.
 */
import type { FastifyPluginCallback, FastifyRequest } from "fastify";
import type { EventMap } from "./core/client.js";
import { BODY_LIMIT, nodeResponse, webHeaders } from "./core/node-http.js";
import { type ClientSource, type GraytowerRequest, requestScope } from "./core/request.js";
import type { EventParams } from "./core/validate.js";
// The build imports it from the package ("@graytower/node/proxy"), so the app shares one copy.
import { createProxy, PROXY_PATHS, type ProxyOptions } from "./proxy.js";

export type {
  ClientLike,
  ClientSource,
  GraytowerRequest,
  RequestEventOptions,
  RequestIdentifyInput,
} from "./core/request.js";

declare module "fastify" {
  interface FastifyRequest {
    /**
     * Graytower for this request, added by `graytowerPlugin()` from `@graytower/node/fastify`.
     * For typed events: `request.graytower as GraytowerRequest<Events>`.
     */
    graytower: GraytowerRequest;
  }
}

/**
 * The plugin that adds `request.graytower` to every request. Pass your `Graytower` client, or a
 * function that returns the client for a request. Register it once, at the root.
 */
export function graytowerPlugin<Events extends EventMap = Record<string, EventParams>>(
  client: ClientSource<Events, FastifyRequest>,
): FastifyPluginCallback {
  const plugin: FastifyPluginCallback = (fastify, _options, done) => {
    fastify.decorateRequest("graytower", null as unknown as GraytowerRequest);
    fastify.addHook("onRequest", (request, _reply, hookDone) => {
      try {
        (request as { graytower: unknown }).graytower = requestScope(client, request, request);
      } catch {}
      hookDone();
    });
    done();
  };
  // What fastify-plugin sets: share the decorator and hook with the parent scope.
  return Object.assign(plugin, {
    [Symbol.for("skip-override")]: true,
    [Symbol.for("fastify.display-name")]: "@graytower/node/fastify",
  });
}

/** Options for `graytowerProxyPlugin()`: those of `createProxy()`, with a required prefix. */
export interface FastifyProxyOptions extends Omit<ProxyOptions, "clientIp" | "prefix"> {
  /** The path the tracker is served under, such as `"/_e"`. Pick a neutral name. */
  prefix: string;
  /**
   * The visitor's IP. Default `request.ip`: the socket address, or, when you set Fastify's
   * `trustProxy`, the address your load balancer reports. Never a header the browser sets.
   */
  clientIp?: ((request: FastifyRequest) => string | null | undefined) | undefined;
}

/**
 * The first-party proxy as a Fastify plugin: it adds routes for the tracker's paths under the
 * prefix, and nothing else. It's encapsulated, with its own body parser that keeps the body as
 * the browser sent it, so your app's parsers and routes are untouched. Never throws.
 *
 * ```ts
 * await app.register(graytowerProxyPlugin({ prefix: "/_e" })); // reads GRAYTOWER_PROXY_SECRET
 * ```
 */
export function graytowerProxyPlugin(options: FastifyProxyOptions): FastifyPluginCallback {
  const prefix = `/${String(options?.prefix ?? "").replace(/^\/+|\/+$/g, "")}`;
  // The routes already fix the paths; the prefix check in createProxy() would also see a
  // prefix the app adds with register(plugin, { prefix }).
  const proxy = createProxy({ ...options, prefix: undefined, clientIp: undefined });

  return (fastify, _options, done) => {
    // Encapsulated: these parsers apply to the routes below only.
    fastify.removeAllContentTypeParsers();
    fastify.addContentTypeParser(
      "*",
      { parseAs: "buffer", bodyLimit: BODY_LIMIT },
      (_request, body, parsed) => parsed(null, body),
    );
    for (const path of Object.keys(PROXY_PATHS)) {
      fastify.route({
        method: ["GET", "HEAD", "POST", "OPTIONS"],
        url: `${prefix === "/" ? "" : prefix}${path}`,
        exposeHeadRoute: false,
        handler: async (request, reply) => {
          let clientIp: string | null | undefined;
          try {
            clientIp = options.clientIp ? options.clientIp(request) : request.ip;
          } catch {}
          const body =
            request.method === "POST" ? (request.body as Uint8Array | undefined) : undefined;
          const response = await proxy(
            new Request(`http://${request.host || "localhost"}${request.url}`, {
              method: request.method,
              headers: webHeaders(request.headers),
              body: (body as BodyInit | undefined) ?? null,
            }),
            { clientIp: clientIp ?? undefined },
          );
          const out = await nodeResponse(response);
          reply.code(out.status);
          for (const [name, value] of out.headers) reply.header(name, value);
          return reply.send(
            request.method === "HEAD" || out.body.length === 0 ? undefined : out.body,
          );
        },
      });
    }
    done();
  };
}
