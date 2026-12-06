// Compiled by scripts/check-consumer-types.mjs against the built package, with the oldest
// supported TypeScript and the newest, under several module resolution modes.
import {
  AuthError,
  createEventId,
  Graytower,
  GraytowerError,
  type GraytowerOptions,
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
// @ts-expect-error anonymousId is required
untyped.track("anything", {});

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

async function direct(): Promise<void> {
  const result: SendResult = await typed.send("logged_in", {
    anonymousId,
    eventId: createEventId(),
    occurredAt: new Date(),
  });
  const status: "accepted" | "duplicate" | "disabled" = result.status;
  void status;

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
}
void direct;
