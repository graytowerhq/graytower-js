// Compiled by scripts/check-consumer-types.mjs against the built package, with the newest
// TypeScript only: Fastify 5 and Hono 5 ship typings that need a newer TypeScript than 5.0.
// The framework middleware, against the frameworks' real published types (devDependencies).
import { Graytower, type IdentifyResult } from "@graytower/node";
import { type GraytowerRequest, graytowerMiddleware } from "@graytower/node/express";
import { graytowerPlugin } from "@graytower/node/fastify";
import {
  type GraytowerVariables,
  graytowerMiddleware as honoGraytower,
} from "@graytower/node/hono";
import { getVisitorId } from "@graytower/node/visitor";
import express from "express";
import Fastify from "fastify";
import { Hono } from "hono";

type AppEvents = { plan_upgraded: { plan: string }; logged_in: never };
const typedClient = new Graytower<AppEvents>();

// Express: app.use() accepts it, and req.graytower is typed.
const expressApp = express();
const untyped = new Graytower();
expressApp.use(graytowerMiddleware(untyped));
expressApp.use(graytowerMiddleware(typedClient));
expressApp.use(graytowerMiddleware((req) => (getVisitorId(req) ? untyped : typedClient)));
expressApp.post("/signup", (req, res) => {
  const visitor: string | undefined = req.graytower.visitorId;
  req.graytower.track("anything");
  req.graytower.track("anything", { userId: "user_42", params: { plan: "pro" } });
  req.graytower.identify({ userId: "user_42", email: "a@example.com" });
  const answer: Promise<IdentifyResult> = req.graytower.signup({ userId: "u" }, { send: true });
  const link: string = req.graytower.crossDomainUrl("https://example.net/pay");
  void [visitor, answer, link];
  // Typed events, by narrowing the helper.
  const typed = req.graytower as GraytowerRequest<AppEvents>;
  typed.track("plan_upgraded", { params: { plan: "pro" } });
  typed.track("logged_in");
  // @ts-expect-error plan_upgraded needs its params
  typed.track("plan_upgraded");
  // @ts-expect-error not an event of AppEvents
  typed.track("unknown_event");
  res.end();
});

// Hono: the variable is typed through the middleware, and through GraytowerVariables.
const honoApp = new Hono().use(honoGraytower(typedClient));
honoApp.get("/", (c) => {
  c.get("graytower").track("plan_upgraded", { params: { plan: "pro" } });
  // @ts-expect-error plan_upgraded needs its params
  c.var.graytower.track("plan_upgraded");
  return c.text("ok");
});
type WorkerEnv = { Bindings: { KEY: string }; Variables: GraytowerVariables };
const workerApp = new Hono<WorkerEnv>();
workerApp.use(honoGraytower((c) => new Graytower({ apiKey: c.env.KEY })));
workerApp.get("/", (c) => {
  c.get("graytower").track("anything");
  return c.text("ok");
});

// Fastify: register() accepts it, and request.graytower is typed.
const fastifyApp = Fastify();
void fastifyApp.register(graytowerPlugin(untyped));
fastifyApp.post("/signup", async (request) => {
  request.graytower.track("anything", { params: { plan: "pro" } });
  return { visitorId: request.graytower.visitorId ?? null };
});

// Next.js: the shared helpers, and helpers bound to a typed client.
import {
  createGraytowerNext,
  getGraytower,
  identify as nextIdentify,
  signup as nextSignup,
  track as nextTrack,
  visitorId as nextVisitorId,
} from "@graytower/node/next";

async function serverAction() {
  await nextTrack("anything", { params: { plan: "pro" } });
  await nextIdentify({ userId: "user_42" });
  const answer: IdentifyResult = await nextSignup({ userId: "user_42" }, { send: true });
  const visitor: string | undefined = await nextVisitorId();
  getGraytower().track("anything", { userId: "user_42" });
  void [answer, visitor];

  const typedNext = createGraytowerNext(new Graytower<AppEvents>());
  await typedNext.track("plan_upgraded", { params: { plan: "pro" } });
  await typedNext.track("logged_in");
  // @ts-expect-error plan_upgraded needs its params
  await typedNext.track("plan_upgraded");
  // @ts-expect-error not an event of AppEvents
  await typedNext.track("unknown_event");
  const lazy = createGraytowerNext(() => new Graytower<AppEvents>({ debug: true }));
  await lazy.send("logged_in");
}
void serverAction;

// Next.js proxy.ts: createNextProxy() composes with NextResponse.next(). Next's own types need
// @types/react, so its proxy type is copied here (next/server: NextProxy); the real-app check
// type-checks the same file against Next itself.
import { createNextProxy } from "@graytower/node/next";

// biome-ignore lint/suspicious/noConfusingVoidType: copied from Next's own NextMiddlewareResult.
type NextProxyResult = Response | null | undefined | void;
type NextProxyLike = (request: Request) => NextProxyResult | Promise<NextProxyResult>;
declare const nextResponseNext: () => Response;

const nextProxyHelper = createNextProxy({ prefix: "/_e", clientIp: (r) => r.headers.get("x-ip") });
export const proxy: NextProxyLike = async (request) =>
  (await nextProxyHelper(request)) ?? nextResponseNext();
const handled: boolean = nextProxyHelper.matches("/_e/js/script.js");
void handled;
// @ts-expect-error the prefix is required
createNextProxy({});

// The proxy adapters, against the frameworks' real types.
import { graytowerProxy as expressGraytowerProxy } from "@graytower/node/express";
import { graytowerProxyPlugin } from "@graytower/node/fastify";
import { graytowerProxy as honoGraytowerProxy } from "@graytower/node/hono";

expressApp.use(expressGraytowerProxy({ prefix: "/_e" }));
expressApp.use("/_e", expressGraytowerProxy({ clientIp: (req) => req.ip }));
honoApp.use(honoGraytowerProxy({ prefix: "/_e" }));
workerApp.use(honoGraytowerProxy<WorkerEnv>({ clientIp: (c) => c.req.header("x-ip") }));
void fastifyApp.register(
  graytowerProxyPlugin({ prefix: "/_e", clientIp: (request) => request.ip }),
);
// @ts-expect-error the Fastify plugin needs a prefix: it registers routes
graytowerProxyPlugin({});
