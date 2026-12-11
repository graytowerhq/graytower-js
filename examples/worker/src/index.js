import { withCrawlerTracking } from "@graytower/crawlers";
import { Graytower } from "@graytower/node";
import { createProxy } from "@graytower/node/proxy";
import { getVisitorId } from "@graytower/node/visitor";

let proxy;

/** The worker's own routes. */
async function handle(request, env, ctx) {
  const url = new URL(request.url);

  // The first-party proxy: serves the tracker from this domain at /_e. On Workers, the
  // visitor's IP and location come from Cloudflare (CF-Connecting-IP, request.cf).
  if (url.pathname.startsWith("/_e/")) {
    proxy ??= createProxy({
      prefix: "/_e",
      secret: env.GRAYTOWER_PROXY_SECRET,
      // Only for this example's CI, which points it at a test server. Leave it out.
      baseUrl: env.GRAYTOWER_BASE_URL,
    });
    return proxy(request);
  }

  if (url.pathname === "/api/upgrade" && request.method === "POST") {
    // On Workers, one client per request, with ctx: deliveries finish through ctx.waitUntil().
    const graytower = new Graytower({
      apiKey: env.GRAYTOWER_SERVER_EVENT_KEY,
      baseUrl: env.GRAYTOWER_BASE_URL, // CI only, as above
      ctx,
    });
    const visitorId = getVisitorId(request);
    if (!visitorId) return Response.json({ error: "no visitor" }, { status: 400 });
    const { plan = "pro" } = await request.json().catch(() => ({}));

    // Queued, and sent through ctx.waitUntil() once the response is out.
    graytower.track("plan_viewed", { anonymousId: visitorId, params: { plan } });
    // Sent now, for the API's answer.
    const result = await graytower.send("plan_upgraded", {
      anonymousId: visitorId,
      params: { plan },
    });
    return Response.json({ status: result.status, visitorId });
  }

  return new Response("Not found", { status: 404 });
}

export default {
  // Sends requests from AI crawlers, search bots and AI agents to AI visibility, with the
  // response's status, through ctx.waitUntil(). People's requests are never sent. The key is the
  // website's public write key.
  fetch: withCrawlerTracking(handle, (env) => ({
    key: env.GRAYTOWER_WRITE_KEY,
    baseUrl: env.GRAYTOWER_BASE_URL, // CI only, as above
  })),
};
