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
