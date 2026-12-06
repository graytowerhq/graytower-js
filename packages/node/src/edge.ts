/**
 * `@graytower/node` for Cloudflare Workers and Vercel Edge (the `workerd` and `edge-light`
 * export conditions). The same API as the Node entry; events are sent right away by default.
 * On Workers, create a client per request and pass `ctx`.
 */
import { type EventMap, GraytowerClient } from "./core/client.js";
import type { GraytowerOptions, Platform } from "./core/config.js";
import { detectRuntime } from "./core/runtime.js";
import type { EventParams } from "./core/validate.js";
import { readEnv } from "./env.js";

export * from "./exports.js";

function edgePlatform(): Platform {
  return {
    env: readEnv,
    runtime: detectRuntime() ?? { name: "edge", version: "unknown" },
    immediateByDefault: true,
  };
}

/**
 * The Graytower server client for Edge runtimes and Cloudflare Workers.
 *
 * ```ts
 * export default {
 *   async fetch(request, env, ctx) {
 *     const graytower = new Graytower({ apiKey: env.GRAYTOWER_SERVER_EVENT_KEY, ctx });
 *     graytower.track("account_created", { anonymousId });
 *     return new Response("ok");
 *   },
 * };
 * ```
 */
export class Graytower<
  Events extends EventMap = Record<string, EventParams>,
> extends GraytowerClient<Events> {
  constructor(options?: GraytowerOptions) {
    super(options, edgePlatform());
  }
}
