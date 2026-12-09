import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthError,
  createEventId,
  GraytowerError,
  NetworkError,
  QuotaError,
  RateLimitError,
  StaleEventError,
  ValidationError,
} from "../src/index.js";
import {
  ANON,
  acceptAll,
  apiError,
  hangingFetch,
  json,
  type RecordedRequest,
  setup,
} from "./helpers.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const ops = (r: RecordedRequest) =>
  (r.body as { operations: { eventId: string }[] }).operations.map((o) => o.eventId);

/** Flushes while moving fake time forward, so retries and timeouts can happen. */
async function flushFor(client: ReturnType<typeof setup>["client"], ms: number): Promise<void> {
  const flushed = client.flush({ timeoutMs: ms });
  await vi.advanceTimersByTimeAsync(ms);
  await flushed;
}

function trackMany(client: ReturnType<typeof setup>["client"], count: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const eventId = createEventId();
    ids.push(eventId);
    client.track("account_created", { anonymousId: ANON, eventId });
  }
  return ids;
}

describe("batch outcomes (the outcome table in errors-and-retries.mdx)", () => {
  it("removes accepted, duplicate and rejected events; reports each rejection once; never resends", async () => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 3);
    api.handler = (r) =>
      json(202, {
        data: {
          results: [
            { eventId: ops(r)[0], status: "accepted" },
            { eventId: ops(r)[1], status: "duplicate" },
            {
              eventId: ops(r)[2],
              status: "rejected",
              error: {
                code: "invalid_payload",
                details: [{ path: "operations.2.type", issue: "reserved" }],
              },
            },
          ],
        },
      });
    await client.flush();
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ValidationError);
    expect(errors[0]?.eventIds).toEqual([ids[2]]);
    expect(errors[0]?.details[0]?.issue).toBe("reserved");
    expect(client.stats()).toMatchObject({ queued: 0, deliveredEvents: 2, rejectedEvents: 1 });
  });

  it("reports a rejected stale event as StaleEventError", async () => {
    const { client, api, errors } = setup();
    trackMany(client, 1);
    api.handler = (r) =>
      json(202, {
        data: {
          results: [
            {
              eventId: ops(r)[0],
              status: "rejected",
              error: {
                code: "stale_event",
                details: [{ path: "eventId", issue: "too_old", serverTime: "a", eventTime: "b" }],
              },
            },
          ],
        },
      });
    await client.flush();
    expect(errors[0]).toBeInstanceOf(StaleEventError);
  });

  it.each([
    ["503 unavailable", () => apiError(503, "unavailable")],
    ["500 internal_error", () => apiError(500, "internal_error")],
    ["429 rate_limited", () => apiError(429, "rate_limited")],
    ["502 from a proxy, as HTML", () => new Response("<html>Bad gateway</html>", { status: 502 })],
    ["a connection reset", () => Promise.reject(new TypeError("fetch failed: ECONNRESET"))],
    ["202 with an empty body", () => new Response("", { status: 202 })],
    ["202 with a truncated body", () => new Response('{"data":{"resu', { status: 202 })],
    ["202 with malformed JSON", () => new Response("not json", { status: 202 })],
    ["202 with too few results", () => json(202, { data: { results: [] } })],
    ["an unknown new 5xx code", () => apiError(507, "storage_full")],
  ])("retries %s with the same event IDs, then delivers", async (_, failure) => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 3);
    let calls = 0;
    api.handler = (r) => (++calls === 1 ? failure() : acceptAll(r));
    await flushFor(client, 5_000);
    expect(api.requests.length).toBe(2);
    expect(ops(api.requests[0] as RecordedRequest)).toEqual(ids);
    expect(ops(api.requests[1] as RecordedRequest)).toEqual(ids);
    expect(errors).toHaveLength(0);
    expect(client.stats()).toMatchObject({ queued: 0, deliveredEvents: 3, droppedEvents: 0 });
  });

  it("retries a request that times out", async () => {
    const { client, api } = setup({ timeoutMs: 1000 });
    trackMany(client, 1);
    let calls = 0;
    api.handler = (r) =>
      ++calls === 1 ? hangingFetch(r.url, { signal: r.signal as AbortSignal }) : acceptAll(r);
    void client.flush({ timeoutMs: 60_000 });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.requests).toHaveLength(2);
    expect(client.stats().deliveredEvents).toBe(1);
  });

  it.each([
    [401, "unauthorized", AuthError],
    [403, "forbidden", AuthError],
    [400, "invalid_payload", ValidationError],
    [413, "payload_too_large", ValidationError],
  ])("drops and reports a batch-level %s %s without retrying", async (status, code, kind) => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 2);
    api.handler = () => apiError(status, code);
    await client.flush();
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(kind);
    expect(errors[0]?.code).toBe(code);
    expect(errors[0]?.eventIds).toEqual(ids);
    expect(errors[0]?.requestId).toBe("req_err");
    expect(client.stats().droppedEvents).toBe(2);
  });
});

describe("backoff and Retry-After", () => {
  it("backs off exponentially with jitter, capped at 60 seconds", async () => {
    const { client, api } = setup({ random: () => 1 });
    const times: number[] = [];
    api.handler = () => {
      times.push(Date.now());
      return apiError(503, "unavailable");
    };
    trackMany(client, 1);
    await flushFor(client, 10 * 60_000);
    const gaps = times.slice(1).map((t, i) => t - (times[i] as number));
    expect(gaps.slice(0, 8)).toEqual([500, 1000, 2000, 4000, 8000, 16000, 32000, 60000]);
    expect(Math.max(...gaps)).toBe(60_000);
  });

  it("uses full jitter: a random fraction of the backoff", async () => {
    const { client, api } = setup({ random: () => 0.25 });
    trackMany(client, 1);
    api.handler = () => apiError(503, "unavailable");
    await flushFor(client, 1);
    api.handler = acceptAll;
    await vi.advanceTimersByTimeAsync(123); // 0.25 × 500 ms = 125 ms after the failure
    expect(api.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(2);
  });

  it.each([
    ["seconds", "30"],
    ["an HTTP date", () => new Date(Date.now() + 30_000).toUTCString()],
  ])("honours Retry-After given as %s", async (_, header) => {
    const { client, api } = setup();
    trackMany(client, 1);
    const value = typeof header === "function" ? header() : header;
    api.handler = () => apiError(429, "rate_limited", {}, { "retry-after": value });
    await flushFor(client, 1);
    api.handler = acceptAll;
    await vi.advanceTimersByTimeAsync(29_000);
    expect(api.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.requests).toHaveLength(2);
  });

  it("on quota_exceeded, sends nothing until retryAfter passes", async () => {
    const { client, api, errors } = setup();
    trackMany(client, 2);
    api.handler = () =>
      apiError(429, "quota_exceeded", { retryAfter: 600 }, { "retry-after": "600" });
    await flushFor(client, 1);
    api.handler = acceptAll;
    trackMany(client, 30); // more than flushAt: still waits for the quota
    await vi.advanceTimersByTimeAsync(599_000);
    expect(api.requests).toHaveLength(1);
    await flushFor(client, 1_000);
    expect(api.batchedIds()).toHaveLength(2 + 32);
    expect(errors).toHaveLength(0);
  });

  it("on a quota wait longer than the retry budget, drops what can't wait and reports it", async () => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 2);
    api.handler = () => apiError(429, "quota_exceeded", { retryAfter: 21_600 });
    await flushFor(client, 1);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe("quota_exceeded");
    expect(errors[0]?.eventIds).toEqual(ids);
    expect(client.stats()).toMatchObject({ queued: 0, droppedEvents: 2 });
  });
});

describe("the 30-minute retry budget", () => {
  it("a 10-minute outage loses no events, and each event is stored exactly once", async () => {
    const { client, api, errors } = setup({ random: Math.random });
    const stored = new Map<string, number>();
    let down = true;
    let call = 0;
    api.handler = async (r) => {
      call++;
      if (down) {
        // Every kind of temporary failure, in turn.
        const failures = [
          () => apiError(503, "unavailable", {}, { "retry-after": "5" }),
          () => Promise.reject(new TypeError("fetch failed")),
          () => new Response("<html>502</html>", { status: 502 }),
          () => new Response('{"data":', { status: 202 }), // stored, then the response was cut
        ];
        const failure = failures[call % failures.length] as () => Response | Promise<Response>;
        if (call % failures.length === 3)
          for (const id of ops(r)) if (!stored.has(id)) stored.set(id, 1);
        return failure();
      }
      const results = ops(r).map((id) => {
        const seen = stored.has(id);
        stored.set(id, (stored.get(id) ?? 0) + (seen ? 0 : 1));
        return { eventId: id, status: seen ? "duplicate" : "accepted" };
      });
      return json(202, { data: { results } });
    };

    const ids: string[] = [];
    // Events keep arriving all through the outage: 5 a minute for 10 minutes.
    for (let minute = 0; minute < 10; minute++) {
      for (let i = 0; i < 5; i++) ids.push(...trackMany(client, 1));
      await vi.advanceTimersByTimeAsync(60_000);
    }
    down = false;
    await flushFor(client, 2 * 60_000);

    expect(errors).toEqual([]);
    expect(client.stats()).toMatchObject({ queued: 0, droppedEvents: 0, deliveredEvents: 50 });
    expect([...stored.keys()].sort()).toEqual([...ids].sort());
    expect([...stored.values()].every((count) => count === 1)).toBe(true);
    // The same IDs were sent on every retry: no request ever carried an ID we didn't create.
    expect(new Set(api.batchedIds()).size).toBe(50);
  });

  it("drops and reports events once they've been retried for 30 minutes", async () => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 3);
    api.handler = () => apiError(503, "unavailable");
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe("unavailable");
    expect(errors[0]?.message).toContain("30 minutes");
    expect(errors[0]?.eventIds).toEqual(ids);
    expect(client.stats()).toMatchObject({ queued: 0, droppedEvents: 3 });
  });
});

describe("concurrency", () => {
  it("never has two requests in flight, and never sends an event twice at once", async () => {
    const { client, api } = setup({ flushAt: 2 });
    let inFlight = 0;
    let maxInFlight = 0;
    api.handler = async (r) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 100));
      inFlight--;
      return acceptAll(r);
    };
    const ids = trackMany(client, 9);
    const flushes = [client.flush(), client.flush(), client.flush()];
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.all(flushes);
    expect(maxInFlight).toBe(1);
    expect(api.batchedIds()).toEqual(ids);
  });

  it("flush() waits for the batch in flight, then sends what arrived meanwhile", async () => {
    const { client, api } = setup();
    api.handler = async (r) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return acceptAll(r);
    };
    const first = trackMany(client, 1);
    const p1 = client.flush();
    await vi.advanceTimersByTimeAsync(10);
    const second = trackMany(client, 1);
    const p2 = client.flush();
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([p1, p2]);
    expect(api.requests.map(ops)).toEqual([first, second]);
  });

  it("flush() gives up waiting after its timeout but keeps the events queued", async () => {
    const { client, api } = setup();
    const ids = trackMany(client, 2);
    api.handler = () => apiError(503, "unavailable", {}, { "retry-after": "120" });
    const flushed = client.flush({ timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    await flushed;
    expect(client.stats().queued).toBe(2);
    api.handler = acceptAll;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(api.batchedIds().slice(-2)).toEqual(ids);
    expect(client.stats().queued).toBe(0);
  });
});

describe("shutdown()", () => {
  it("flushes what's queued and is idempotent", async () => {
    const { client, api } = setup();
    const ids = trackMany(client, 3);
    const a = client.shutdown();
    const b = client.shutdown();
    expect(a).toBe(b);
    await a;
    expect(api.batchedIds()).toEqual(ids);
  });

  it("cuts a backoff wait short, makes one last attempt, and returns on time", async () => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 2);
    api.handler = () => apiError(503, "unavailable", {}, { "retry-after": "60" });
    await flushFor(client, 1);
    expect(api.requests).toHaveLength(1);

    api.handler = acceptAll;
    let done = false;
    void client.shutdown({ timeoutMs: 5000 }).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(api.batchedIds()).toEqual([...ids, ...ids]);
    expect(errors).toHaveLength(0);
  });

  it("keeps retrying a brief failure until its timeout, so a blip doesn't lose events", async () => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 2);
    let calls = 0;
    api.handler = (r) => (++calls === 1 ? apiError(503, "unavailable") : acceptAll(r));
    const done = client.shutdown({ timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(500); // the first backoff, with random() = 1
    await done;
    expect(errors).toHaveLength(0);
    expect(api.batchedIds()).toEqual([...ids, ...ids]);
    expect(client.stats()).toMatchObject({ queued: 0, deliveredEvents: 2 });
  });

  it("reports events still unsent when no retry fits in its timeout", async () => {
    const { client, api, errors } = setup();
    const ids = trackMany(client, 2);
    api.handler = () => apiError(503, "unavailable");
    let done = false;
    void client.shutdown({ timeoutMs: 5000 }).then(() => {
      done = true;
    });
    // Attempts at 0, 0.5 s, 1.5 s and 3.5 s; the next backoff (8 s) would pass the deadline.
    await vi.advanceTimersByTimeAsync(3500);
    expect(done).toBe(true);
    expect(api.requests).toHaveLength(4);
    expect(errors.map((e) => e.code)).toEqual(["shutdown_unsent"]);
    expect(errors[0]?.eventIds).toEqual(ids);
    expect(client.stats()).toMatchObject({ queued: 0, droppedEvents: 2 });
  });

  it("doesn't wait for a Retry-After longer than its timeout", async () => {
    const { client, api, errors } = setup();
    trackMany(client, 1);
    api.handler = () => apiError(429, "rate_limited", {}, { "retry-after": "60" });
    let done = false;
    void client.shutdown({ timeoutMs: 5000 }).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(api.requests).toHaveLength(1);
    expect(errors.map((e) => e.code)).toEqual(["shutdown_unsent"]);
  });

  it("aborts a hanging request when its timeout passes", async () => {
    const { client, api, errors } = setup({ timeoutMs: 60_000 });
    trackMany(client, 1);
    api.handler = (r) => hangingFetch(r.url, { signal: r.signal as AbortSignal });
    let done = false;
    void client.shutdown({ timeoutMs: 2000 }).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(errors.map((e) => e.code)).toEqual(["shutdown_unsent"]);
  });

  it("makes send() and payments.attribute() throw afterwards", async () => {
    const { client } = setup();
    await client.shutdown();
    await expect(client.send("a", { anonymousId: ANON })).rejects.toMatchObject({
      code: "client_shutdown",
    });
    await expect(
      client.payments.attribute({ paymentIntentId: "pi_1", visitorId: ANON }),
    ).rejects.toMatchObject({ code: "client_shutdown" });
  });

  it("stays safe while track() calls keep arriving", async () => {
    const { client, api } = setup();
    trackMany(client, 2);
    const shutdown = client.shutdown();
    trackMany(client, 2);
    await shutdown;
    trackMany(client, 2);
    await vi.runAllTimersAsync();
    expect(api.batchedIds()).toHaveLength(2);
  });
});

describe("send()", () => {
  it("resolves with the status, the eventId and the Request-Id", async () => {
    const { client, api } = setup();
    const eventId = createEventId();
    const result = await client.send("a", { anonymousId: ANON, eventId });
    expect(result).toEqual({ status: "accepted", eventId, requestId: "req_test" });
    api.handler = (r) =>
      json(202, {
        data: { eventId: (r.body as { eventId: string }).eventId, status: "duplicate" },
      });
    expect((await client.send("a", { anonymousId: ANON, eventId })).status).toBe("duplicate");
  });

  it("retries a temporary failure with the same eventId", async () => {
    const { client, api } = setup();
    let calls = 0;
    api.handler = (r) => (++calls < 3 ? apiError(503, "unavailable") : acceptAll(r));
    const pending = client.send("a", { anonymousId: ANON });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result.status).toBe("accepted");
    const sent = api.requests.map((r) => (r.body as { eventId: string }).eventId);
    expect(new Set(sent).size).toBe(1);
    expect(sent).toHaveLength(3);
  });

  it("gives up after 3 attempts within about 5 seconds", async () => {
    const { client, api } = setup();
    api.handler = () => apiError(503, "unavailable");
    const pending = client.send("a", { anonymousId: ANON }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(5000);
    const error = await pending;
    expect(error).toBeInstanceOf(GraytowerError);
    expect(error.code).toBe("unavailable");
    expect(error.retryable).toBe(true);
    expect(api.requests).toHaveLength(3);
  });

  it("gives up within 5 seconds when the server never answers, even with a long timeoutMs", async () => {
    const { client } = setup({ timeoutMs: 30_000, fetch: hangingFetch });
    let error: unknown;
    void client.send("a", { anonymousId: ANON }).catch((e) => {
      error = e;
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).code).toBe("timeout");
  });

  it("throws RateLimitError at once when Retry-After is long, so the job runner waits", async () => {
    const { client, api } = setup();
    api.handler = () => apiError(429, "rate_limited", {}, { "retry-after": "30" });
    const error = await client.send("a", { anonymousId: ANON }).catch((e) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfter).toBe(30);
    expect(api.requests).toHaveLength(1);
  });

  it("honours a short Retry-After", async () => {
    const { client, api } = setup();
    let calls = 0;
    api.handler = (r) =>
      ++calls === 1 ? apiError(429, "rate_limited", {}, { "retry-after": "1" }) : acceptAll(r);
    const pending = client.send("a", { anonymousId: ANON });
    await vi.advanceTimersByTimeAsync(999);
    expect(api.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).status).toBe("accepted");
  });

  it("throws QuotaError with retryAfter at once", async () => {
    const { client, api } = setup();
    api.handler = () => apiError(429, "quota_exceeded", { retryAfter: 21_600 });
    const error = await client.send("a", { anonymousId: ANON }).catch((e) => e);
    expect(error).toBeInstanceOf(QuotaError);
    expect(error.retryAfter).toBe(21_600);
    expect(api.requests).toHaveLength(1);
  });

  it.each([
    ["stale_event", 400, StaleEventError],
    ["invalid_payload", 400, ValidationError],
    ["unauthorized", 401, AuthError],
    ["forbidden", 403, AuthError],
  ])("throws %s at once, without retrying", async (code, status, kind) => {
    const { client, api } = setup();
    api.handler = () =>
      apiError(status, code, {
        details: [{ path: "eventId", issue: "too_old", serverTime: "s", eventTime: "e" }],
      });
    const error = await client.send("a", { anonymousId: ANON }).catch((e) => e);
    expect(error).toBeInstanceOf(kind);
    expect(error.code).toBe(code);
    expect(error.requestId).toBe("req_err");
    expect(error.retryable).toBe(false);
    expect(api.requests).toHaveLength(1);
  });

  it("throws ValidationError for invalid input without a request", async () => {
    const { client, api } = setup();
    const error = await client
      .send("a", { anonymousId: "not-a-uuid", params: { n: 1 as unknown as string } })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details.map((d: { path: string }) => d.path)).toEqual(["anonymousId", "params.n"]);
    expect(api.requests).toHaveLength(0);
  });
});

describe("payments.attribute()", () => {
  it("resolves with the API's answer", async () => {
    const { client, api } = setup();
    const result = await client.payments.attribute({
      paymentIntentId: "pi_123",
      visitorId: ANON,
      userId: "  user_42  ",
    });
    expect(result).toEqual({
      status: "attributed",
      paymentIntentId: "pi_123",
      updated: true,
      ingested: false,
      requestId: "req_test",
    });
    expect(api.requests[0]?.body).toEqual({
      paymentIntentId: "pi_123",
      visitorId: ANON,
      userId: "user_42",
    });
  });

  it("resolves a test key's answer: test: true, and no PaymentIntent for a Checkout Session", async () => {
    const { client, api } = setup();
    api.handler = () =>
      json(200, { data: { paymentIntentId: null, updated: false, ingested: false, test: true } });
    const result = await client.payments.attribute({ checkoutSessionId: "cs_1", visitorId: ANON });
    expect(result).toEqual({
      status: "attributed",
      paymentIntentId: null,
      updated: false,
      ingested: false,
      test: true,
      requestId: "req_test",
    });
    expect(api.requests).toHaveLength(1);
  });

  it.each([
    "identity_mode_limited",
    "stripe_not_connected",
    "checkout_incomplete",
    "payment_intent_unavailable",
    "metadata_conflict",
  ])("throws %s (409) at once, without retrying", async (code) => {
    const { client, api } = setup();
    api.handler = () => apiError(409, code);
    const error = await client.payments
      .attribute({ checkoutSessionId: "cs_1", userId: "u" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(GraytowerError);
    expect(error.code).toBe(code);
    expect(error.retryable).toBe(false);
    expect(api.requests).toHaveLength(1);
  });

  it("retries unavailable, then succeeds", async () => {
    const { client, api } = setup();
    let calls = 0;
    api.handler = (r) => (++calls === 1 ? apiError(503, "unavailable") : acceptAll(r));
    const pending = client.payments.attribute({ paymentIntentId: "pi_1", userId: "u" });
    await vi.advanceTimersByTimeAsync(250);
    expect((await pending).status).toBe("attributed");
  });

  it.each([
    [{ visitorId: ANON }, "paymentIntentId"],
    [{ paymentIntentId: "pi_1", checkoutSessionId: "cs_1", visitorId: ANON }, "paymentIntentId"],
    [{ paymentIntentId: "pi_1" }, "visitorId"],
    [{ paymentIntentId: "ch_1", visitorId: ANON }, "paymentIntentId"],
    [{ checkoutSessionId: "cs_1", visitorId: "0193a3f0-7c4e-7a51-8b2d-4f6e9c1d2a3b" }, "visitorId"],
    [{ checkoutSessionId: "cs_1", userId: "x".repeat(257) }, "userId"],
  ])("rejects %o before sending", async (input, path) => {
    const { client, api } = setup();
    const error = await client.payments.attribute(input).catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details[0].path).toBe(path);
    expect(api.requests).toHaveLength(0);
  });
});

describe("onError", () => {
  it("is called for every problem when given, and never breaks the app when it throws", async () => {
    const { client } = setup({
      onError: () => {
        throw new Error("user bug");
      },
    });
    expect(() => client.track("a", {} as never)).not.toThrow();
  });

  it("by default logs each code at most once every 5 minutes", async () => {
    const { client, logger } = setup({ onError: undefined });
    client.track("a", { anonymousId: "nope" });
    client.track("a", { anonymousId: "nope" });
    expect(logger.lines.filter((l) => l.level === "error")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    client.track("a", { anonymousId: "nope" });
    expect(logger.lines.filter((l) => l.level === "error")).toHaveLength(2);
  });
});
