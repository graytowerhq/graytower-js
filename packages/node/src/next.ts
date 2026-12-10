/**
 * `@graytower/node/next`: Graytower in Next.js route handlers, server actions, and server
 * components. The helpers read the visitor from `cookies()` and make sure what they queue is
 * sent, through `after()`, before the function stops.
 *
 * ```ts
 * "use server";
 * import { signup, track } from "@graytower/node/next";
 *
 * export async function createAccount(form: FormData) {
 *   const user = await db.users.create(form);
 *   await signup({ userId: user.id, email: user.email });
 *   await track("plan_selected", { params: { plan: "pro" } });
 * }
 * ```
 *
 * They use one shared client per process, created on first use from the environment
 * (`GRAYTOWER_SERVER_EVENT_KEY`). For other options or typed events, use `createGraytowerNext()`.
 * Outside a request (scripts, cron jobs), use a client from `@graytower/node` instead.
 */
// With ".js": Next has no "exports" map, and Node loads this file natively when an app lists the
// package in serverExternalPackages. Next's bundler resolves both forms to the same module.
import { cookies } from "next/headers.js";
import { after } from "next/server.js";
import type {
  EventMap,
  EventName,
  GraytowerClient,
  IdentifyOptions,
  IdentifyResult,
  ParamsOf,
  SendResult,
} from "./core/client.js";
import { type RequestEventArgs, type RequestIdentifyInput, requestScope } from "./core/request.js";
import type { EventParams } from "./core/validate.js";
// The build points this at the package itself ("@graytower/node"), so the app and these helpers
// share one copy of the client, resolved for the right runtime (Node or Edge).
import { Graytower } from "./index.js";
// Likewise "@graytower/node/proxy" in the build.
import { createProxy, type ProxyOptions } from "./proxy.js";

export type { RequestEventOptions, RequestIdentifyInput } from "./core/request.js";

/** The Graytower helpers for Next.js: each call reads the visitor from the current request. */
export interface GraytowerNext<Events extends EventMap = Record<string, EventParams>> {
  /** The client the helpers use. */
  readonly client: GraytowerClient<Events>;
  /** The visitor's Graytower ID from the `_gt_id` cookie, or `undefined`. */
  visitorId(): Promise<string | undefined>;
  /** `track()` for this visitor. Queued, sent through `after()`; never throws. */
  track<Name extends EventName<Events>>(
    name: Name,
    ...options: RequestEventArgs<ParamsOf<Events, Name>>
  ): Promise<void>;
  /** `send()` for this visitor: sent now, resolves with the API's answer. */
  send<Name extends EventName<Events>>(
    name: Name,
    ...options: RequestEventArgs<ParamsOf<Events, Name>>
  ): Promise<SendResult>;
  /** `identify()` for this visitor. Queued and sent through `after()`, or `{ send: true }` to send it now. */
  identify(
    input: RequestIdentifyInput,
    options: IdentifyOptions & { send: true },
  ): Promise<IdentifyResult>;
  identify(
    input: RequestIdentifyInput,
    options?: IdentifyOptions & { send?: false | undefined },
  ): Promise<void>;
  /** `signup()` for this visitor. Queued and sent through `after()`, or `{ send: true }` to send it now. */
  signup(
    input: RequestIdentifyInput,
    options: IdentifyOptions & { send: true },
  ): Promise<IdentifyResult>;
  signup(
    input: RequestIdentifyInput,
    options?: IdentifyOptions & { send?: false | undefined },
  ): Promise<void>;
  /** `crossDomainUrl()` for this visitor: a link to another of the website's root domains. */
  crossDomainUrl(url: string | URL): Promise<string>;
}

const SHARED = Symbol.for("@graytower/node/next");

/**
 * The shared client: one per process, created on first use with the default options (the key
 * from `GRAYTOWER_SERVER_EVENT_KEY`). Kept on `globalThis`, so it survives hot reloads and
 * bundles that load this module more than once.
 */
export function getGraytower<
  Events extends EventMap = Record<string, EventParams>,
>(): GraytowerClient<Events> {
  const store = globalThis as { [SHARED]?: GraytowerClient<Events> };
  store[SHARED] ??= new Graytower<Events>();
  return store[SHARED];
}

/**
 * Helpers bound to your own client, for other options or typed events:
 *
 * ```ts
 * // lib/graytower.ts
 * export const graytower = createGraytowerNext(new Graytower<Events>({ debug: true }));
 * ```
 *
 * Pass a function to create the client on first use. Create the helpers once, in a module.
 */
export function createGraytowerNext<Events extends EventMap = Record<string, EventParams>>(
  client: GraytowerClient<Events> | (() => GraytowerClient<Events>),
): GraytowerNext<Events> {
  let instance: GraytowerClient<Events> | undefined;
  const get = (): GraytowerClient<Events> => {
    instance ??= typeof client === "function" ? client() : client;
    return instance;
  };

  /** The helper for the current request. Outside a request, it has no visitor ID. */
  const scope = async () => {
    let store: Awaited<ReturnType<typeof cookies>> | undefined;
    try {
      store = await cookies();
    } catch (error) {
      // Only "called outside a request scope" is ours to handle: everything else, Next's own
      // control flow included (dynamic rendering, prerender bailouts), must reach Next.
      if (!outsideRequest(error)) throw error;
    }
    return requestScope(get, undefined, store);
  };

  /** Sends what's queued once the response is done, before the function stops. */
  const flushAfter = () => {
    try {
      after(() => get().flush());
    } catch {
      // Outside a request: the client's own timer sends it.
    }
  };

  const link = async (
    method: "identify" | "signup",
    input: RequestIdentifyInput,
    options: IdentifyOptions | undefined,
  ): Promise<IdentifyResult | undefined> => {
    const request = await scope();
    if (options?.send) return request[method](input, { ...options, send: true });
    request[method](input, options as IdentifyOptions & { send?: false });
    flushAfter();
    return undefined;
  };

  return {
    get client() {
      return get();
    },
    visitorId: async () => (await scope()).visitorId,
    async track(name, ...options) {
      (await scope()).track(name, ...options);
      flushAfter();
    },
    send: async (name, ...options) => (await scope()).send(name, ...options),
    identify: (input: RequestIdentifyInput, options?: IdentifyOptions) =>
      link("identify", input, options),
    signup: (input: RequestIdentifyInput, options?: IdentifyOptions) =>
      link("signup", input, options),
    crossDomainUrl: async (url) => (await scope()).crossDomainUrl(url),
  } as GraytowerNext<Events>;
}

const shared = /* @__PURE__ */ createGraytowerNext(getGraytower);

/** The visitor's Graytower ID from the `_gt_id` cookie, or `undefined`. */
export const visitorId: GraytowerNext["visitorId"] = shared.visitorId;
/** `track()` for the current visitor, with the shared client. Sent through `after()`; never throws. */
export const track: GraytowerNext["track"] = shared.track;
/** `send()` for the current visitor, with the shared client: sent now, resolves with the answer. */
export const send: GraytowerNext["send"] = shared.send;
/** `identify()` for the current visitor, with the shared client. */
export const identify: GraytowerNext["identify"] = shared.identify;
/** `signup()` for the current visitor, with the shared client. */
export const signup: GraytowerNext["signup"] = shared.signup;
/** A link to another of the website's root domains that keeps the current visitor. */
export const crossDomainUrl: GraytowerNext["crossDomainUrl"] = shared.crossDomainUrl;

/** Options for `createNextProxy()`: those of `createProxy()`, with the prefix required. */
export interface NextProxyOptions extends ProxyOptions {
  /**
   * The path the tracker is served under, such as `"/e"`. Required: the proxy sees every request
   * your `matcher` sends it, and serves only the tracker's paths under this prefix. With a
   * `basePath`, include it (`"/docs/e"`). Pick a neutral name: avoid `analytics`, `stats`,
   * `track`, and `graytower`.
   */
  prefix: string;
}

/**
 * The first-party proxy for `proxy.ts` (Next.js 16; `middleware.ts` before). It answers the
 * tracker's paths under the prefix and resolves to `undefined` for everything else, so your own
 * proxy logic carries on:
 *
 * ```ts
 * // proxy.ts
 * import { NextResponse, type NextRequest } from "next/server";
 * import { createNextProxy } from "@graytower/node/next";
 *
 * const graytower = createNextProxy({ prefix: "/e" }); // reads GRAYTOWER_PROXY_SECRET
 *
 * export async function proxy(request: NextRequest) {
 *   return (await graytower(request)) ?? NextResponse.next();
 * }
 * export const config = { matcher: ["/e/:path*"] };
 * ```
 *
 * On Vercel, the visitor's IP and location come from the platform. Elsewhere (`next start`
 * behind your own load balancer), pass `clientIp` to read the IP from a header you trust.
 * Never throws.
 */
export function createNextProxy(options: NextProxyOptions): ((
  request: Request,
) => Promise<Response | undefined>) & {
  matches(request: Request | URL | string): boolean;
} {
  const prefix =
    typeof options?.prefix === "string" ? options.prefix.replace(/^\/+|\/+$/g, "") : "";
  const proxy = createProxy({ ...options, prefix });
  const logger = options?.logger ?? console;
  let warned = false;
  const matches = (request: Request | URL | string) => prefix !== "" && proxy.matches(request);
  return Object.assign(
    async (request: Request) => {
      if (!prefix && !warned) {
        warned = true;
        try {
          logger.error(
            '[graytower] createNextProxy() needs a prefix, such as { prefix: "/e" }: the tracker isn\'t served until it has one.',
          );
        } catch {}
      }
      return matches(request) ? proxy(request) : undefined;
    },
    { matches },
  );
}

/**
 * Next's error for `cookies()` outside a request (scripts, cron jobs, `instrumentation.ts`).
 * Matched by its message, as Next exposes no check for it; `next/navigation`'s
 * `unstable_rethrow` can't be used here, as importing it breaks route handlers' builds.
 */
function outsideRequest(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return (
    message.includes("outside a request scope") || message.includes("dynamic-api-wrong-context")
  );
}
