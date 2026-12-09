import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventId, Graytower, ValidationError } from "../src/index.js";
import { ANON, BASE_URL, json, type RecordedRequest, setup } from "./helpers.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function operations(request: RecordedRequest | undefined): Record<string, unknown>[] {
  return (
    (request?.body as { operations?: Record<string, unknown>[] } | undefined)?.operations ?? []
  );
}

/** Answers `conflict` for operations that link a visitor and user, `accepted` for the rest. */
function conflictOnLinks(code: string) {
  return (request: RecordedRequest) => {
    const answer = (op: Record<string, unknown>) =>
      op.anonymousId !== undefined && (op.userId !== undefined || op.email !== undefined)
        ? { eventId: op.eventId, status: "conflict", code }
        : { eventId: op.eventId, status: "accepted" };
    if (request.path.endsWith("/batch")) {
      return json(202, { data: { results: operations(request).map(answer) } });
    }
    return json(202, { data: answer(request.body as Record<string, unknown>) });
  };
}

describe("events with a userId", () => {
  it("sends a userId-only event, trimmed, with no anonymousId", async () => {
    const { client, api, errors } = setup();
    client.track("invoice_sent", { userId: "  user_42  ", params: { count: "3" } });
    await client.flush();
    expect(errors).toHaveLength(0);
    expect(operations(api.requests[0])).toEqual([
      {
        type: "invoice_sent",
        eventId: expect.any(String),
        userId: "user_42",
        params: { count: "3" },
      },
    ]);
  });

  it("sends both IDs when both are given", async () => {
    const { client, api } = setup();
    const eventId = createEventId();
    await client.send("account_created", { anonymousId: ANON, userId: "user_42", eventId });
    expect(api.requests[0]?.body).toEqual({
      type: "account_created",
      eventId,
      anonymousId: ANON,
      userId: "user_42",
    });
  });

  it("leaves an event with neither ID to the server, which knows if the website is cookieless", async () => {
    const { client, api, errors } = setup();
    client.track("nightly_report", {} as never);
    await client.flush();
    expect(errors).toHaveLength(0);
    expect(operations(api.requests[0])).toEqual([
      { type: "nightly_report", eventId: expect.any(String) },
    ]);
  });

  it("rejects a userId over 256 characters before sending", async () => {
    const { client, api } = setup();
    const error = await client.send("a", { userId: "u".repeat(257) }).catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details).toEqual([{ path: "userId", issue: "too_long" }]);
    expect(api.requests).toHaveLength(0);
  });

  it("resolves send() with a conflict and its code, without retrying", async () => {
    const { client, api, errors } = setup();
    api.handler = conflictOnLinks("account_switch_requires_reset");
    const result = await client.send("account_created", { anonymousId: ANON, userId: "user_42" });
    expect(result).toMatchObject({ status: "conflict", code: "account_switch_requires_reset" });
    expect(api.requests).toHaveLength(1);
    expect(errors).toHaveLength(0);
  });

  it("counts a queued event's conflict as delivered and warns with the event name", async () => {
    const { client, api, errors, logger } = setup();
    api.handler = conflictOnLinks("crossed_identities");
    client.track("account_created", { anonymousId: ANON, userId: "user_42" });
    client.track("invoice_sent", { userId: "user_42" });
    await client.flush();
    expect(errors).toHaveLength(0);
    expect(client.stats()).toMatchObject({ deliveredEvents: 2, identifyConflicts: 1 });
    const warnings = logger.lines.filter((l) => l.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("crossed_identities");
    expect(warnings[0]?.message).toContain("account_created");
  });
});

describe("lifecycle events", () => {
  it.each(["trial_started", "free_trial"] as const)(
    "sends %s like any event, with its plan",
    async (name) => {
      const { client, api, errors } = setup();
      client.track(name, { userId: "user_42", params: { plan: "pro" } });
      await client.flush();
      expect(errors).toHaveLength(0);
      expect(operations(api.requests[0])).toEqual([
        { type: name, eventId: expect.any(String), userId: "user_42", params: { plan: "pro" } },
      ]);
    },
  );
});

describe("signup()", () => {
  it("queues a signup operation in order with events", async () => {
    const { client, api, errors } = setup();
    client.track("page_ready", { anonymousId: ANON });
    expect(
      client.signup({ anonymousId: ANON, userId: " user_42 ", email: "ada@example.com" }),
    ).toBeUndefined();
    client.track("trial_started", { anonymousId: ANON, userId: "user_42" });
    await client.flush();
    expect(errors).toHaveLength(0);
    const ops = operations(api.requests[0]);
    expect(ops.map((op) => op.type)).toEqual(["page_ready", "signup", "trial_started"]);
    expect(ops[1]).toEqual({
      type: "signup",
      eventId: expect.any(String),
      anonymousId: ANON,
      userId: "user_42",
      email: "ada@example.com",
    });
  });

  it.each([
    ["no anonymousId", { userId: "user_42" }],
    ["no userId or email", { anonymousId: ANON }],
    ["no input", undefined],
  ])("with %s: reports a ValidationError, never throws, and sends nothing", async (_, input) => {
    const { client, api, errors } = setup();
    expect(() => client.signup(input as never)).not.toThrow();
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ValidationError);
    expect(errors[0]?.message).toContain("Invalid signup");
  });

  it("with { send: true }, posts to the events endpoint and resolves with the answer", async () => {
    const { client, api } = setup();
    const eventId = createEventId();
    const result = await client.signup(
      { anonymousId: ANON, userId: "user_42", eventId },
      { send: true },
    );
    expect(result).toEqual({ status: "accepted", eventId, requestId: "req_test" });
    expect(api.requests[0]?.path).toBe("/api/v1/events");
    expect(api.requests[0]?.body).toEqual({
      type: "signup",
      eventId,
      anonymousId: ANON,
      userId: "user_42",
    });
  });

  it("resolves a conflict with its code", async () => {
    const { client, api, errors } = setup();
    api.handler = conflictOnLinks("account_switch_requires_reset");
    const result = await client.signup({ anonymousId: ANON, userId: "user_42" }, { send: true });
    expect(result).toMatchObject({ status: "conflict", code: "account_switch_requires_reset" });
    expect(errors).toHaveLength(0);
  });

  it("resolves disabled without a key, and is ignored after shutdown() when queued", async () => {
    const disabled = new Graytower({ disabled: true, baseUrl: BASE_URL });
    expect((await disabled.signup({ anonymousId: ANON, userId: "u" }, { send: true })).status).toBe(
      "disabled",
    );

    const { client, api, logger } = setup();
    await client.shutdown();
    client.signup({ anonymousId: ANON, userId: "user_42" });
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    expect(logger.lines.some((l) => l.message.includes("signup() after shutdown()"))).toBe(true);
  });
});
