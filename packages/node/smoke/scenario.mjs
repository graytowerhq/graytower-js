// The same scenario for every runtime: queue events, send one directly, attribute a payment,
// check that a redirect is refused, and shut down. Returns the IDs that must reach the API.
export async function runScenario({ Graytower, createEventId }, baseUrl, extra = {}) {
  const anonymousId = "123e4567-e89b-42d3-a456-426614174000";
  const errors = [];
  const graytower = new Graytower({
    apiKey: "gts_smoke_events",
    paymentsApiKey: "gts_smoke_payments",
    baseUrl,
    flushMode: "batched",
    onError: (error) => errors.push(`${error.code}: ${error.message}`),
    random: () => 0,
    ...extra,
  });

  const ids = [];
  for (let i = 0; i < 5; i++) {
    const eventId = createEventId();
    ids.push(eventId);
    graytower.track("smoke_test", { anonymousId, eventId, params: { index: String(i) } });
  }
  await graytower.flush({ timeoutMs: 5000 });

  const sent = await graytower.send("smoke_direct", { anonymousId });
  if (sent.status !== "accepted") throw new Error(`send() returned ${sent.status}`);
  ids.push(sent.eventId);

  const attributed = await graytower.payments.attribute({
    paymentIntentId: "pi_smoke",
    visitorId: anonymousId,
  });
  if (attributed.status !== "attributed")
    throw new Error(`attribute() returned ${attributed.status}`);

  const redirected = new Graytower({
    apiKey: "gts_smoke_events",
    baseUrl: `${baseUrl}/redirect`,
    retry: { maxDirectAttempts: 1 },
  });
  const refused = await redirected.send("smoke_redirect", { anonymousId }).then(
    () => false,
    (error) => error.code === "network_error",
  );
  if (!refused) throw new Error("A redirect was followed");

  await graytower.shutdown();
  if (errors.length > 0) throw new Error(`onError was called: ${errors.join("; ")}`);
  if (graytower.stats().queued !== 0) throw new Error("Events are still queued");
  return ids;
}
