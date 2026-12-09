/**
 * The request-scoped helper the framework middleware attaches: the client's methods, with the
 * visitor ID already read from the request. Shared by `/express`, `/hono`, and `/fastify`.
 *
 * Only types come from the client, so each framework entry stays small: the app passes in its
 * own `Graytower` instance.
 */
import { crossDomainUrl, getVisitorId, type VisitorIdSource } from "../visitor.js";
import type {
  EventMap,
  EventName,
  GraytowerClient,
  IdentifyInput,
  IdentifyOptions,
  IdentifyResult,
  ParamsOf,
  ParamsOption,
  SendResult,
} from "./client.js";
import type { EventParams } from "./validate.js";

/**
 * A `Graytower` instance, from the Node or the Edge entry. (The class itself, not just its
 * methods, so that `Graytower<Events>` passes its event types on to the helper.)
 */
export type ClientLike<Events extends EventMap = Record<string, EventParams>> =
  GraytowerClient<Events>;

/**
 * A client, or a function that creates one for a request: for example on Cloudflare Workers,
 * where each request gets its own client with its `ctx`. The function is called at most once per
 * request, and only when the request tracks something.
 */
export type ClientSource<Events extends EventMap, Context> =
  | ClientLike<Events>
  | ((context: Context) => ClientLike<Events>);

/**
 * Options for the helper's `track()` and `send()`: the same as the client's, but `anonymousId`
 * defaults to the request's visitor ID. Pass `userId` too to link the visitor to your user.
 */
export type RequestEventOptions<P = EventParams> = {
  /** Default: the request's visitor ID (`_gt_id` cookie). */
  anonymousId?: string | undefined;
  /** Your own user ID, as sent to `identify()`. With a visitor ID, it also links the two. */
  userId?: string | undefined;
  /** A UUIDv7. Generated when left out. */
  eventId?: string | undefined;
  /** When the event happened. Default: now. Within the last 24 hours. */
  occurredAt?: Date | string | undefined;
} & ParamsOption<P>;

/** The options argument: optional when the event has no required params. */
export type RequestEventArgs<P> =
  // biome-ignore lint/complexity/noBannedTypes: `{}` tests whether every option is optional.
  {} extends RequestEventOptions<P>
    ? [options?: RequestEventOptions<P>]
    : [options: RequestEventOptions<P>];

/** What the helper's `identify()` and `signup()` take: `anonymousId` defaults to the request's visitor ID. */
export type RequestIdentifyInput = Omit<IdentifyInput, "anonymousId"> & {
  /** Default: the request's visitor ID (`_gt_id` cookie). */
  anonymousId?: string | undefined;
};

/**
 * The Graytower helper for one request (`req.graytower`, `c.get("graytower")`,
 * `request.graytower`): the client's methods with the visitor ID already filled in.
 */
export interface GraytowerRequest<Events extends EventMap = Record<string, EventParams>> {
  /** The visitor's Graytower ID from the `_gt_id` cookie, or `undefined` (no cookie, or a cookieless website). */
  readonly visitorId: string | undefined;
  /** `graytower.track()` for this visitor. Queued; never throws. */
  track<Name extends EventName<Events>>(
    name: Name,
    ...options: RequestEventArgs<ParamsOf<Events, Name>>
  ): void;
  /** `graytower.send()` for this visitor: sent now, resolves with the API's answer. */
  send<Name extends EventName<Events>>(
    name: Name,
    ...options: RequestEventArgs<ParamsOf<Events, Name>>
  ): Promise<SendResult>;
  /** `graytower.identify()` for this visitor. Queued by default; `{ send: true }` sends it now. */
  identify(
    input: RequestIdentifyInput,
    options: IdentifyOptions & { send: true },
  ): Promise<IdentifyResult>;
  identify(
    input: RequestIdentifyInput,
    options?: IdentifyOptions & { send?: false | undefined },
  ): void;
  /** `graytower.signup()` for this visitor. Queued by default; `{ send: true }` sends it now. */
  signup(
    input: RequestIdentifyInput,
    options: IdentifyOptions & { send: true },
  ): Promise<IdentifyResult>;
  signup(
    input: RequestIdentifyInput,
    options?: IdentifyOptions & { send?: false | undefined },
  ): void;
  /** `crossDomainUrl()` for this visitor: a link to another of the website's root domains. */
  crossDomainUrl(url: string | URL): string;
}

// biome-ignore lint/suspicious/noExplicitAny: the helper forwards whatever the client accepts.
type Forward = (...args: any[]) => any;

/**
 * Creates the helper for one request. Reads the visitor ID now; creates the client (through
 * `source`, when it's a function) only when a method is first called. Never throws.
 */
export function requestScope<Events extends EventMap, Context>(
  source: ClientSource<Events, Context>,
  context: Context,
  request: VisitorIdSource,
): GraytowerRequest<Events> {
  const visitorId = getVisitorId(request);
  let client: ClientLike<Events> | undefined;
  const get = (): ClientLike<Events> => {
    client ??= typeof source === "function" ? source(context) : source;
    return client;
  };
  const withVisitor = (options: unknown) => {
    const given = options && typeof options === "object" ? options : {};
    const anonymousId = (given as { anonymousId?: unknown }).anonymousId ?? visitorId;
    return { ...given, anonymousId };
  };
  /** Queued calls never throw, like the client's own: a failing client factory is logged. */
  const queued = (run: () => void) => {
    try {
      run();
    } catch (error) {
      console.error("[graytower] couldn't create the client for this request.", error);
    }
  };

  return {
    visitorId,
    track(name, ...options) {
      queued(() => (get().track as Forward)(name, withVisitor(options[0])));
    },
    send(name, ...options) {
      try {
        return (get().send as Forward)(name, withVisitor(options[0]));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    identify(input: RequestIdentifyInput, options?: IdentifyOptions) {
      return link("identify", input, options);
    },
    signup(input: RequestIdentifyInput, options?: IdentifyOptions) {
      return link("signup", input, options);
    },
    crossDomainUrl: (url) => crossDomainUrl(url, { visitorId }),
  } as GraytowerRequest<Events>;

  function link(
    method: "identify" | "signup",
    input: RequestIdentifyInput,
    options: IdentifyOptions | undefined,
  ): Promise<IdentifyResult> | undefined {
    if (options?.send) {
      try {
        return (get()[method] as Forward)(withVisitor(input), options);
      } catch (error) {
        return Promise.reject(error);
      }
    }
    queued(() => (get()[method] as Forward)(withVisitor(input), options));
    return undefined;
  }
}
