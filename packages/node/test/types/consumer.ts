// Compiled by scripts/check-consumer-types.mjs against the built package, with the oldest
// supported TypeScript and the newest, under several module resolution modes.
import {
  AuthError,
  createEventId,
  Graytower,
  GraytowerError,
  type GraytowerOptions,
  type IdentifyConflictCode,
  type IdentifyResult,
  QuotaError,
  RateLimitError,
  type SendResult,
} from "@graytower/node";

declare const anonymousId: string;

const options: GraytowerOptions = {
  apiKey: undefined,
  paymentsApiKey: "gts_x",
  flushMode: "immediate",
  onError: (error) => console.error(error.code, error.requestId, error.eventIds),
};

const untyped = new Graytower(options);
untyped.track("anything", { anonymousId });
untyped.track("anything", { anonymousId, params: { plan: "pro", coupon: undefined } });
// @ts-expect-error params are strings
untyped.track("anything", { anonymousId, params: { seats: 3 } });
// @ts-expect-error anonymousId, userId, or both
untyped.track("anything", {});
untyped.track("anything", { userId: "user_42" });
untyped.track("anything", { anonymousId, userId: "user_42" });
// @ts-expect-error userId is a string
untyped.track("anything", { userId: 42 });
// Lifecycle names have fixed params, whatever the event map.
untyped.track("trial_started", { userId: "user_42", params: { plan: "pro" } });
untyped.track("free_trial", { anonymousId });
// @ts-expect-error a trial accepts only plan
untyped.track("trial_started", { userId: "user_42", params: { coupon: "x" } });

type Events = {
  account_created: { plan: "free" | "pro" };
  logged_in: never;
  invited: { role?: string };
};
const typed = new Graytower<Events>();
typed.track("account_created", { anonymousId, params: { plan: "pro" } });
// @ts-expect-error params are required for account_created
typed.track("account_created", { anonymousId });
// @ts-expect-error plan must be free or pro
typed.track("account_created", { anonymousId, params: { plan: "team" } });
typed.track("logged_in", { anonymousId });
// @ts-expect-error logged_in has no params
typed.track("logged_in", { anonymousId, params: { a: "b" } });
typed.track("invited", { anonymousId });
// @ts-expect-error unknown event name
typed.track("unknown_event", { anonymousId });
typed.track("trial_started", { userId: "user_42", params: { plan: "pro" } });

async function direct(): Promise<void> {
  const result: SendResult = await typed.send("logged_in", {
    anonymousId,
    eventId: createEventId(),
    occurredAt: new Date(),
  });
  if (result.status === "conflict") {
    const code: IdentifyConflictCode = result.code;
    void code;
  } else {
    const status: "accepted" | "duplicate" | "disabled" = result.status;
    void status;
  }

  const attribution = await typed.payments.attribute({ checkoutSessionId: "cs_1", userId: "u" });
  if (attribution.status === "attributed") {
    const ingested: boolean = attribution.ingested;
    void ingested;
  }

  try {
    await typed.flush({ timeoutMs: 1000 });
    await typed.shutdown({ timeoutMs: 1000 });
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof QuotaError) {
      const wait: number | undefined = error.retryAfter;
      void wait;
    } else if (error instanceof AuthError) {
      const code: string = error.code;
      void code;
    } else if (error instanceof GraytowerError && error.retryable) {
      throw error;
    }
  }
  const stats = typed.stats();
  void stats.droppedEvents;
  const conflicts: number = stats.identifyConflicts;
  void conflicts;

  // Queued identify returns nothing; { send: true } resolves with the answer.
  typed.identify({ anonymousId, userId: "user_42" });
  // @ts-expect-error a queued identify returns no promise
  typed.identify({ anonymousId, userId: "user_42" }).then(() => {});
  typed.identify({ anonymousId, email: "ada@example.com" }, { send: false });
  const identified: IdentifyResult = await typed.identify(
    { anonymousId, userId: "user_42", email: "ada@example.com", occurredAt: new Date() },
    { send: true },
  );
  if (identified.status === "conflict") {
    const code: IdentifyConflictCode = identified.code;
    const known: boolean = code === "account_switch_requires_reset";
    void known;
  }
  // @ts-expect-error anonymousId is required
  typed.identify({ userId: "user_42" });
  // @ts-expect-error userId is a string
  typed.identify({ anonymousId, userId: 42 });
  // @ts-expect-error no traits in 1.0
  typed.identify({ anonymousId, userId: "u", traits: { plan: "pro" } });

  // signup() takes what identify() takes, and answers the same way.
  typed.signup({ anonymousId, userId: "user_42", email: "ada@example.com" });
  // @ts-expect-error a queued signup returns no promise
  typed.signup({ anonymousId, userId: "user_42" }).then(() => {});
  const signedUp: IdentifyResult = await typed.signup(
    { anonymousId, userId: "user_42" },
    { send: true },
  );
  void signedUp;
  // @ts-expect-error signup needs the visitor
  typed.signup({ userId: "user_42" });
}
void direct;

// @graytower/node/visitor, with the request types of common frameworks. The framework types are
// copied in their published shapes (not installed), so this stays free of framework packages.
import {
  type CrossDomainUrlOptions,
  crossDomainUrl,
  getVisitorId,
  type VisitorIdSource,
} from "@graytower/node/visitor";

declare const webRequest: Request;
const fromRequest: string | undefined = getVisitorId(webRequest);
void fromRequest;
getVisitorId(webRequest.headers);
getVisitorId("_gt_id=3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70");
getVisitorId(undefined);

// Next.js: cookies() (ReadonlyRequestCookies) and NextRequest.
type RequestCookie = { name: string; value: string };
declare const nextCookies: {
  get(...args: [name: string] | [RequestCookie]): RequestCookie | undefined;
  getAll(): RequestCookie[];
  has(name: string): boolean;
};
declare const nextRequest: Request & { cookies: typeof nextCookies };
getVisitorId(nextCookies);
getVisitorId(nextRequest);

// Express (with or without cookie-parser) and Fastify: Node's IncomingHttpHeaders.
type IncomingHttpHeaders = {
  cookie?: string | undefined;
  "set-cookie"?: string[] | undefined;
  [header: string]: string | string[] | undefined;
};
// biome-ignore lint/suspicious/noExplicitAny: @types/express declares req.cookies as any.
declare const expressReq: { headers: IncomingHttpHeaders; cookies: any; method: string };
declare const fastifyRequest: { headers: IncomingHttpHeaders; raw: unknown; id: string };
getVisitorId(expressReq);
getVisitorId(fastifyRequest);

// Hono: the context's req is a HonoRequest.
declare const honoContext: {
  req: {
    raw: Request;
    header(name: string): string | undefined;
    header(): Record<string, string>;
  };
  json(value: unknown): Response;
};
getVisitorId(honoContext);

// SvelteKit: cookies.get() returns the string.
declare const svelteCookies: { get(name: string, opts?: object): string | undefined };
getVisitorId(svelteCookies);

const source: VisitorIdSource = webRequest;
void source;
// @ts-expect-error not a request, cookie store, or header
getVisitorId(42);

// crossDomainUrl() takes a string or a URL and always returns a string.
const crossOptions: CrossDomainUrlOptions = { visitorId: getVisitorId(webRequest) };
const crossLink: string = crossDomainUrl("https://checkout.example.net/pay", crossOptions);
void crossLink;
crossDomainUrl(new URL("https://example.net"), { visitorId: null });
// @ts-expect-error the visitor ID is required, even when it may be undefined
crossDomainUrl("https://example.net", {});

// @graytower/node/stripe: the result spreads into the Stripe SDK's metadata params.
import {
  type CheckoutMetadata,
  checkoutMetadata,
  USER_METADATA_KEY,
  VISITOR_METADATA_KEY,
} from "@graytower/node/stripe";

type StripeMetadataParam = { [name: string]: string | number | null };
declare const stripeSessionParams: { metadata?: StripeMetadataParam; mode: "payment" };
const metadata: CheckoutMetadata = checkoutMetadata({
  visitorId: getVisitorId(webRequest),
  userId: "user_42",
});
const sessionParams: typeof stripeSessionParams = {
  mode: "payment",
  metadata: { order: "1", ...metadata },
};
void sessionParams;
const customerMetadata: StripeMetadataParam = checkoutMetadata({ userId: "user_42" });
void customerMetadata;
const keys: ["graytower_visitor_id", "graytower_user_id"] = [
  VISITOR_METADATA_KEY,
  USER_METADATA_KEY,
];
void keys;
// @ts-expect-error userId is a string, not a number
checkoutMetadata({ userId: 42 });
// Passed directly, without a spread, as Stripe's `metadata?: MetadataParam | ""`.
declare const createSession: (params: { metadata?: StripeMetadataParam | "" }) => void;
createSession({ metadata: checkoutMetadata({ userId: "user_42" }) });

// @graytower/node/proxy: one Web-standard handler.
import { createProxy, PROXY_PATHS, type ProxyHandler } from "@graytower/node/proxy";

const proxy: ProxyHandler = createProxy({ prefix: "/_e", clientIp: (r) => r.headers.get("x-ip") });
const proxied: Promise<Response> = proxy(webRequest, {
  clientIp: "203.0.113.7",
  geo: { country: "DE" },
});
void proxied;
const isTracker: boolean = proxy.matches("/_e/js/script.js");
void isTracker;
void PROXY_PATHS["/api/collect"]?.cacheable;
// A Next.js route handler export: Next passes its context ({ params }) as the second argument.
type RouteHandler = (
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) => Promise<Response>;
const asRoute: RouteHandler = proxy;
void asRoute;
proxy(webRequest, { params: Promise.resolve({}) });
// @ts-expect-error clientIp is a string
proxy(webRequest, { clientIp: 42 });
// @ts-expect-error the secret is a string
createProxy({ secret: 42 });
