// Runs against a real Graytower deployment with a dedicated CI website, using a test-mode
// Custom events key, so nothing reaches the website's reports or event allowance:
//   GRAYTOWER_CI_BASE_URL=https://graytower.app GRAYTOWER_SERVER_EVENT_KEY=gtt_… node smoke/integration.mjs
//
// There's no read API yet, so storage is checked through deduplication: sending an eventId
// again must come back `duplicate`, which the API only says for an event it stored. Test-mode
// deduplication covers the website's last 100 test requests, far more than one run sends.
import { createEventId, Graytower } from "../dist/index.js";

const baseUrl = process.env.GRAYTOWER_CI_BASE_URL;
const key = process.env.GRAYTOWER_SERVER_EVENT_KEY;
if (!baseUrl || !key) {
  console.error("Set GRAYTOWER_CI_BASE_URL and GRAYTOWER_SERVER_EVENT_KEY (a gtt_ test key).");
  process.exit(1);
}
if (!key.startsWith("gtt_")) {
  console.error(
    "GRAYTOWER_SERVER_EVENT_KEY must be a test key (gtt_…), so CI never writes live data.",
  );
  process.exit(1);
}

// A fixed visitor for the CI website, so test events stay on one visitor.
const anonymousId = "00000000-0000-4000-8000-00000000c1c1";
const errors = [];
const graytower = new Graytower({
  baseUrl,
  flushMode: "batched",
  onError: (error) => errors.push(`${error.code}: ${error.message} (${error.requestId ?? "-"})`),
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const direct = await graytower.send("sdk_ci_direct", { anonymousId, params: { sdk: "node" } });
assert(direct.status === "accepted", `send() returned ${direct.status}`);
const again = await graytower.send("sdk_ci_direct", { anonymousId, eventId: direct.eventId });
assert(again.status === "duplicate", `resending returned ${again.status}, not duplicate`);

// Identify: the same visitor and user on every run, so it's idempotent and never conflicts.
const userId = "sdk_ci_user";
const identified = await graytower.identify({ anonymousId, userId }, { send: true });
assert(identified.status === "accepted", `identify() returned ${JSON.stringify(identified)}`);
const identifiedAgain = await graytower.identify(
  { anonymousId, userId, eventId: identified.eventId },
  { send: true },
);
assert(identifiedAgain.status === "duplicate", `re-identifying returned ${identifiedAgain.status}`);

// Events and an identify call queued together go in one ordered batch.
const queued = Array.from({ length: 3 }, () => createEventId());
const queuedIdentify = createEventId();
graytower.track("sdk_ci_queued", { anonymousId, eventId: queued[0] });
graytower.identify({ anonymousId, userId, eventId: queuedIdentify });
for (const eventId of queued.slice(1)) graytower.track("sdk_ci_queued", { anonymousId, eventId });
await graytower.flush({ timeoutMs: 15_000 });
const stats = graytower.stats();
assert(
  stats.deliveredEvents === 4 && stats.identifyConflicts === 0,
  `queued: ${JSON.stringify(stats)}`,
);
for (const eventId of queued) {
  const result = await graytower.send("sdk_ci_queued", { anonymousId, eventId });
  assert(result.status === "duplicate", `queued event ${eventId} wasn't stored`);
}
const queuedAgain = await graytower.identify(
  { anonymousId, userId, eventId: queuedIdentify },
  { send: true },
);
assert(queuedAgain.status === "duplicate", "the queued identify wasn't stored");

await graytower.shutdown();
assert(errors.length === 0, `onError: ${errors.join("; ")}`);
console.log(
  `ok: 4 test events and 2 identify calls stored on ${new URL(baseUrl).host}, and retries came back duplicate`,
);
