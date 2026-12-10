import { graytower } from "../../../lib/graytower";

/** Upgrades the visitor's plan, and tells Graytower: one event queued, one sent for its answer. */
export async function POST(request: Request) {
  const { plan = "pro" } = (await request.json().catch(() => ({}))) as { plan?: string };

  // Queued, and sent through after() once the response is out.
  await graytower.track("plan_viewed", { params: { plan } });
  // Sent now, for the API's answer.
  const result = await graytower.send("plan_upgraded", { params: { plan } });

  return Response.json({ status: result.status, visitorId: (await graytower.visitorId()) ?? null });
}
