import { Graytower } from "@graytower/node";
import { graytowerMiddleware, graytowerProxy } from "@graytower/node/hono";
import { serve } from "@hono/node-server";
import { Hono } from "hono";

// One client per process. The key comes from GRAYTOWER_SERVER_EVENT_KEY.
const graytower = new Graytower({
  // Only for this example's CI, which points it at a test server. Leave it out in your app.
  baseUrl: process.env.GRAYTOWER_BASE_URL,
});

const app = new Hono()
  // Serves the tracker from this site at /_e, so fewer ad blockers stop it. The secret comes from
  // GRAYTOWER_PROXY_SECRET; the visitor's IP is the connection's address.
  .use(
    graytowerProxy({
      prefix: "/_e",
      // Only for this example's CI. Leave it out in your app.
      baseUrl: process.env.GRAYTOWER_BASE_URL,
    }),
  )
  // Sets c.get("graytower"): the client's methods, with the visitor ID read from the _gt_id cookie.
  .use(graytowerMiddleware(graytower));

/** Upgrades the visitor's plan, and tells Graytower: one event queued, one sent for its answer. */
app.post("/api/upgrade", async (c) => {
  const { plan = "pro" } = await c.req.json().catch(() => ({}));
  const gt = c.get("graytower");
  gt.track("plan_viewed", { params: { plan } }); // queued
  const result = await gt.send("plan_upgraded", { params: { plan } }); // sent now
  return c.json({ status: result.status, visitorId: gt.visitorId ?? null });
});

const server = serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) }, (info) => {
  console.log(`listening on ${info.port}`);
});

// Send what's queued before the process stops.
process.on("SIGTERM", async () => {
  await graytower.shutdown();
  server.close();
});
