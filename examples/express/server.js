import { Graytower } from "@graytower/node";
import { graytowerMiddleware, graytowerProxy } from "@graytower/node/express";
import express from "express";

// One client per process. The key comes from GRAYTOWER_SERVER_EVENT_KEY.
const graytower = new Graytower({
  // Only for this example's CI, which points it at a test server. Leave it out in your app.
  baseUrl: process.env.GRAYTOWER_BASE_URL,
});

const app = express();
// Serves the tracker from this site at /_e, so fewer ad blockers stop it. Before express.json(),
// so it forwards the body as the browser sent it. The secret comes from GRAYTOWER_PROXY_SECRET;
// the visitor's IP is req.ip (set Express's "trust proxy" behind a load balancer).
app.use(
  graytowerProxy({
    prefix: "/_e",
    // Only for this example's CI. Leave it out in your app.
    baseUrl: process.env.GRAYTOWER_BASE_URL,
  }),
);
app.use(express.json());
// Adds req.graytower: the client's methods, with the visitor ID read from the _gt_id cookie.
app.use(graytowerMiddleware(graytower));

/** Upgrades the visitor's plan, and tells Graytower: one event queued, one sent for its answer. */
app.post("/api/upgrade", async (req, res, next) => {
  try {
    const plan = req.body?.plan ?? "pro";
    req.graytower.track("plan_viewed", { params: { plan } }); // queued
    const result = await req.graytower.send("plan_upgraded", { params: { plan } }); // sent now
    res.json({ status: result.status, visitorId: req.graytower.visitorId ?? null });
  } catch (error) {
    next(error);
  }
});

const server = app.listen(Number(process.env.PORT ?? 3000), () => {
  console.log(`listening on ${server.address().port}`);
});

// Send what's queued before the process stops.
process.on("SIGTERM", async () => {
  await graytower.shutdown();
  server.close();
});
