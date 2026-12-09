import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventId, SDK_VERSION, ValidationError } from "../src/index.js";
import { ANON, KEY, setup } from "./helpers.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("track() never throws", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const throwingGetter = {
    get anonymousId(): string {
      throw new Error("boom");
    },
  };

  it.each([
    ["circular params", { anonymousId: ANON, params: circular }],
    ["BigInt params", { anonymousId: ANON, params: { n: 10n } }],
    ["null params", { anonymousId: ANON, params: { plan: null } }],
    ["number params", { anonymousId: ANON, params: { count: 3 } }],
    ["object params", { anonymousId: ANON, params: { nested: { a: "b" } } }],
    ["params that aren't an object", { anonymousId: ANON, params: "plan=pro" }],
    ["an anonymousId that isn't a UUID", { anonymousId: "visitor-1" }],
    ["an empty userId", { userId: "  " }],
    ["a number userId", { userId: 42 }],
    ["a version-8 anonymousId", { anonymousId: "0189c2a4-7b1e-8c3d-8e4f-5a6b7c8d9e0f" }],
    ["no options", undefined],
    ["a throwing getter", throwingGetter],
    ["a bad eventId", { anonymousId: ANON, eventId: "123e4567-e89b-42d3-a456-426614174000" }],
    ["an invalid Date", { anonymousId: ANON, occurredAt: new Date("nope") }],
  ])("with %s: reports a ValidationError and sends nothing", async (_, options) => {
    const { client, api, errors } = setup();
    expect(() => client.track("account_created", options as never)).not.toThrow();
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ValidationError);
  });

  it("strips undefined params and keeps string ones", async () => {
    const { client, api, errors } = setup();
    client.track("account_created", {
      anonymousId: ANON,
      params: { plan: "pro", coupon: undefined },
    });
    await client.flush();
    expect(errors).toHaveLength(0);
    const op = (
      (api.requests[0] as { body: unknown }).body as { operations: Record<string, unknown>[] }
    ).operations[0];
    expect(op?.params).toEqual({ plan: "pro" });
  });

  it("leaves name rules to the server, so a newer API can allow more", async () => {
    const { client, api, errors } = setup();
    client.track("signup", { anonymousId: ANON });
    client.track("Not A Valid Name", { anonymousId: ANON });
    await client.flush();
    expect(errors).toHaveLength(0);
    expect(api.batchedIds()).toHaveLength(2);
  });

  it("accepts a large event under 16 KB and rejects one over it before sending", async () => {
    const { client, api, errors } = setup();
    const params: Record<string, string> = {};
    for (let i = 0; i < 10; i++) params[`k${i}`] = "€".repeat(255); // ≈ 7.7 KB of UTF-8
    client.track("account_created", { anonymousId: ANON, params });
    client.track("account_created", { anonymousId: ANON, occurredAt: "x".repeat(17_000) });
    await client.flush();
    expect(api.batchedIds()).toHaveLength(1);
    expect(errors.map((e) => e.code)).toEqual(["payload_too_large"]);
  });
});

describe("queueing", () => {
  it("sends after flushIntervalMs", async () => {
    const { client, api } = setup({ flushIntervalMs: 5000 });
    client.track("a", { anonymousId: ANON });
    await vi.advanceTimersByTimeAsync(4999);
    expect(api.requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.requests).toHaveLength(1);
  });

  it("sends as soon as flushAt events are queued", async () => {
    const { client, api } = setup({ flushAt: 3 });
    client.track("a", { anonymousId: ANON });
    client.track("b", { anonymousId: ANON });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.requests).toHaveLength(0);
    client.track("c", { anonymousId: ANON });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.requests).toHaveLength(1);
    expect(api.batchedIds()).toHaveLength(3);
  });

  it("in immediate mode, sends calls from one synchronous turn as one request", async () => {
    const { client, api } = setup({ flushMode: "immediate" });
    for (let i = 0; i < 5; i++) client.track("a", { anonymousId: ANON });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.requests).toHaveLength(1);
    expect(api.batchedIds()).toHaveLength(5);
  });

  it("splits batches at 100 events and keeps their order", async () => {
    const { client, api } = setup({ flushAt: 1000 });
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) {
      const eventId = createEventId();
      ids.push(eventId);
      client.track("a", { anonymousId: ANON, eventId });
    }
    await client.flush();
    const sizes = api.requests.map((r) => (r.body as { operations: unknown[] }).operations.length);
    expect(sizes).toEqual([100, 100, 50]);
    expect(api.batchedIds()).toEqual(ids);
  });

  it("splits batches at 256 KB, measured on the whole request body", async () => {
    const { client, api } = setup({ flushAt: 1000 });
    const params: Record<string, string> = {};
    for (let i = 0; i < 10; i++) params[`key_${i}`] = "€".repeat(255); // ≈ 7.7 KB per event
    for (let i = 0; i < 70; i++) client.track("a", { anonymousId: ANON, params });
    await client.flush();
    expect(api.requests.length).toBeGreaterThan(1);
    for (const request of api.requests) {
      expect(new TextEncoder().encode(request.rawBody).length).toBeLessThanOrEqual(262_144);
    }
    expect(api.batchedIds()).toHaveLength(70);
  });

  it("drops the oldest events when the queue is full, and counts them", async () => {
    const { client, api, errors } = setup({ maxQueueSize: 3, flushAt: 100 });
    const ids = Array.from({ length: 5 }, () => createEventId());
    for (const eventId of ids) client.track("a", { anonymousId: ANON, eventId });
    expect(errors.map((e) => e.code)).toEqual(["queue_overflow", "queue_overflow"]);
    expect(errors.flatMap((e) => e.eventIds)).toEqual(ids.slice(0, 2));
    expect(client.stats().droppedEvents).toBe(2);
    await client.flush();
    expect(api.batchedIds()).toEqual(ids.slice(2));
  });

  it("ignores track() after shutdown, with one warning", async () => {
    const { client, api, logger } = setup();
    await client.shutdown();
    client.track("a", { anonymousId: ANON });
    client.track("b", { anonymousId: ANON });
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    expect(logger.lines.filter((l) => l.level === "warn")).toHaveLength(1);
  });

  it("keeps the eventId it was given and sends occurredAt as ISO 8601", async () => {
    const { client, api } = setup();
    const eventId = createEventId();
    client.track("a", {
      anonymousId: ANON,
      eventId,
      occurredAt: new Date("2026-12-06T10:00:00.000Z"),
    });
    await client.flush();
    expect(
      ((api.requests[0] as { body: unknown }).body as { operations: unknown[] }).operations[0],
    ).toEqual({
      type: "a",
      eventId,
      anonymousId: ANON,
      occurredAt: "2026-12-06T10:00:00.000Z",
    });
  });
});

describe("requests", () => {
  it("send the key, JSON, the SDK's User-Agent, and refuse redirects", async () => {
    const { client, api } = setup();
    client.track("a", { anonymousId: ANON });
    await client.flush();
    await client.send("a", { anonymousId: ANON });
    await client.payments.attribute({ paymentIntentId: "pi_1", visitorId: ANON });
    for (const request of api.requests) {
      expect(request.method).toBe("POST");
      expect(request.headers["content-type"]).toBe("application/json");
      expect(request.headers["user-agent"]).toMatch(
        new RegExp(
          `^graytower-node/${SDK_VERSION.replace(/\./g, "\\.")} \\(node/\\d+\\.\\d+\\.\\d+; api/v1\\)$`,
        ),
      );
      expect(request.redirect).toBe("error");
    }
    expect(api.requests.map((r) => r.headers.authorization)).toEqual([
      `Bearer ${KEY}`,
      `Bearer ${KEY}`,
      "Bearer gts_test_payments_key",
    ]);
  });

  it("debug logs show names, IDs and Request-Ids, never the key or params", async () => {
    const { client, logger } = setup({ debug: true });
    client.track("account_created", { anonymousId: ANON, params: { secret_plan: "top-secret" } });
    await client.flush();
    await client.send("account_created", { anonymousId: ANON, params: { plan: "top-secret" } });
    const text = logger.lines.map((l) => l.message).join("\n");
    expect(text).toContain("account_created");
    expect(text).toContain("req_test");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("top-secret");
    expect(text).not.toContain("secret_plan");
  });
});
