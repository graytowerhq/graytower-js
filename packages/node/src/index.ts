/**
 * `@graytower/node` for Node.js, Bun, Deno, and Node serverless functions (Vercel, AWS Lambda,
 * Netlify, Google Cloud). Edge runtimes and Cloudflare Workers resolve `./edge.ts` instead.
 */
import { type EventMap, GraytowerClient } from "./core/client.js";
import type { GraytowerOptions, Platform } from "./core/config.js";
import { detectRuntime, SERVERLESS_ENV } from "./core/runtime.js";
import type { EventParams } from "./core/validate.js";
import { processLike, readEnv } from "./env.js";

export * from "./exports.js";

function nodePlatform(): Platform {
  let runtime = detectRuntime();
  if (!runtime) {
    let node: string | undefined;
    try {
      node = processLike()?.versions?.node;
    } catch {}
    runtime = { name: node ? "node" : "unknown", version: node ?? "unknown" };
  }
  const edge = runtime.name === "workerd" || runtime.name === "edge-light";
  return {
    env: readEnv,
    runtime,
    immediateByDefault: edge || SERVERLESS_ENV.some((name) => readEnv(name) !== undefined),
  };
}

/**
 * The Graytower server client.
 *
 * ```ts
 * const graytower = new Graytower(); // reads GRAYTOWER_SERVER_EVENT_KEY
 * graytower.track("account_created", { anonymousId, params: { plan: "pro" } });
 * ```
 *
 * The constructor never throws: a missing or wrong key logs once, and the client becomes a no-op.
 */
export class Graytower<
  Events extends EventMap = Record<string, EventParams>,
> extends GraytowerClient<Events> {
  constructor(options?: GraytowerOptions) {
    super(options, nodePlatform());
  }
}
