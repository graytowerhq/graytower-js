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
import { type ClientSource, type GraytowerRequest, requestScope } from "./core/request.js";
import type { EventParams } from "./core/validate.js";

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
