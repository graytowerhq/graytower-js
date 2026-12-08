import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthError,
  createEventId,
  Graytower,
  GraytowerError,
  ValidationError,
} from "../src/index.js";
import {
  ANON,
  acceptAll,
  apiError,
  BASE_URL,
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

function operations(request: RecordedRequest | undefined): Record<string, unknown>[] {
  return (
    (request?.body as { operations?: Record<string, unknown>[] } | undefined)?.operations ?? []
  );
}

describe("identify() queued", () => {
  it("returns undefined at once and sends nothing until the batch goes", async () => {
    const { client, api } = setup();
    expect(client.identify({ anonymousId: ANON, userId: "user_42" })).toBeUndefined();
    expect(api.requests).toHaveLength(0);
    await client.flush();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.path).toBe("/api/v1/events/batch");
  });

  it("shares the batch with events, in the order they were called", async () => {
    const { client, api, errors } = setup();
    client.track("page_ready", { anonymousId: ANON });
    client.identify({ anonymousId: ANON, userId: "  user_42  ", email: "ada@example.com" });
    client.track("account_created", { anonymousId: ANON });
    await client.flush();
    expect(errors).toHaveLength(0);
    expect(api.requests).toHaveLength(1);
    const ops = operations(api.requests[0]);
    expect(ops.map((op) => op.kind ?? op.type)).toEqual([
      "page_ready",
      "identify",
      "account_created",
    ]);
    expect(ops[1]).toEqual({
      kind: "identify",
      eventId: expect.any(String),
      anonymousId: ANON,
      userId: "user_42",
      email: "ada@example.com",
    });
    expect(client.stats()).toMatchObject({ deliveredEvents: 3, identifyConflicts: 0 });
  });

  it("counts a conflict as delivered, never reports it as an error, and warns", async () => {
    const { client, api, errors, logger } = setup();
    api.handler = (request) => {
      const ops = operations(request);
      return json(202, {
        data: {
          results: ops.map((op) =>
            op.kind === "identify"
              ? { eventId: op.eventId, status: "conflict", code: "account_switch_requires_reset" }
              : { eventId: op.eventId, status: "accepted" },
          ),
        },
      });
    };
    client.identify({ anonymousId: ANON, userId: "user_42" });
    client.identify({ anonymousId: ANON, userId: "user_43" });
    client.track("account_created", { anonymousId: ANON });
    await client.flush();
    expect(errors).toHaveLength(0);
    expect(api.requests).toHaveLength(1);
    expect(client.stats()).toMatchObject({
      deliveredEvents: 3,
      rejectedEvents: 0,
      identifyConflicts: 2,
      queued: 0,
    });
    const warnings = logger.lines.filter((l) => l.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("account_switch_requires_reset");
  });

  it("reports a rejected identify through onError, like an event", async () => {
    const { client, api, errors } = setup();
    api.handler = (request) =>
      json(202, {
        data: {
          results: operations(request).map((op) => ({
            eventId: op.eventId,
            status: "rejected",
            error: {
              code: "invalid_payload",
              details: [{ path: "userId", issue: "looks_like_email" }],
            },
          })),
        },
      });
    client.identify({ anonymousId: ANON, userId: "ada@example.com" });
    await client.flush();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ValidationError);
    expect(errors[0]?.message).toContain("looks_like_email");
    expect(client.stats().rejectedEvents).toBe(1);
  });

  const throwingGetter = {
    get anonymousId(): string {
      throw new Error("boom");
    },
  };

  it.each([
    ["no userId or email", { anonymousId: ANON }],
    ["no anonymousId", { userId: "user_42" }],
    ["a cookieless placeholder that isn't a UUID", { anonymousId: "abc", userId: "user_42" }],
    ["an empty userId", { anonymousId: ANON, userId: "   " }],
    ["a userId over 256 characters", { anonymousId: ANON, userId: "u".repeat(257) }],
    ["a number userId", { anonymousId: ANON, userId: 42 }],
    ["an email over 320 characters", { anonymousId: ANON, email: `${"a".repeat(320)}@x.co` }],
    ["a bad eventId", { anonymousId: ANON, userId: "u", eventId: ANON }],
    ["an invalid Date", { anonymousId: ANON, userId: "u", occurredAt: new Date("nope") }],
    ["no input", undefined],
    ["a throwing getter", throwingGetter],
  ])("with %s: reports a ValidationError, never throws, and sends nothing", async (_, input) => {
    const { client, api, errors } = setup();
    expect(() => client.identify(input as never)).not.toThrow();
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ValidationError);
  });

  it("is ignored after shutdown()", async () => {
    const { client, api, logger } = setup();
    await client.shutdown();
    client.identify({ anonymousId: ANON, userId: "user_42" });
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    expect(logger.lines.some((l) => l.message.includes("identify() after shutdown()"))).toBe(true);
  });
});

describe("identify(input, { send: true })", () => {
  it("sends it now and resolves with the answer", async () => {
    const { client, api } = setup();
    const eventId = createEventId();
    const result = await client.identify(
      { anonymousId: ANON, userId: "user_42", eventId, occurredAt: new Date(Date.now()) },
      { send: true },
    );
    expect(result).toEqual({ status: "accepted", eventId, requestId: "req_test" });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.path).toBe("/api/v1/identify");
    expect(api.requests[0]?.headers.authorization).toBe("Bearer gts_test_events_key");
    expect(api.requests[0]?.body).toEqual({
      kind: "identify",
      eventId,
      anonymousId: ANON,
      userId: "user_42",
      occurredAt: expect.any(String),
    });
  });

  it.each(["crossed_identities", "account_switch_requires_reset", "a_future_code"])(
    "resolves a %s conflict with its code, without retrying",
    async (code) => {
      const { client, api, errors } = setup();
      api.handler = (request) =>
        json(202, {
          data: {
            eventId: (request.body as { eventId: string }).eventId,
            status: "conflict",
            code,
          },
        });
      const result = await client.identify(
        { anonymousId: ANON, userId: "user_42", email: "ada@example.com" },
        { send: true },
      );
      expect(result).toMatchObject({ status: "conflict", code });
      expect(api.requests).toHaveLength(1);
      expect(errors).toHaveLength(0);
    },
  );

  it("resolves duplicate for a retried eventId", async () => {
    const { client, api } = setup();
    api.handler = (request) =>
      json(202, {
        data: { eventId: (request.body as { eventId: string }).eventId, status: "duplicate" },
      });
    const result = await client.identify({ anonymousId: ANON, userId: "u" }, { send: true });
    expect(result.status).toBe("duplicate");
  });

  it("throws identity_mode_limited (409) at once, without retrying", async () => {
    const { client, api } = setup();
    api.handler = () => apiError(409, "identity_mode_limited");
    const error = await client
      .identify({ anonymousId: ANON, userId: "u" }, { send: true })
      .catch((e) => e);
    expect(error).toBeInstanceOf(GraytowerError);
    expect(error.code).toBe("identity_mode_limited");
    expect(error.retryable).toBe(false);
    expect(api.requests).toHaveLength(1);
  });

  it("retries unavailable with the same eventId, then succeeds", async () => {
    const { client, api } = setup();
    let calls = 0;
    api.handler = (r) => (++calls === 1 ? apiError(503, "unavailable") : acceptAll(r));
    const pending = client.identify({ anonymousId: ANON, userId: "u" }, { send: true });
    await vi.advanceTimersByTimeAsync(250);
    expect((await pending).status).toBe("accepted");
    expect(api.requests).toHaveLength(2);
    expect(api.requests[0]?.rawBody).toBe(api.requests[1]?.rawBody);
  });

  it("rejects invalid input with a ValidationError before sending", async () => {
    const { client, api } = setup();
    const error = await client.identify({ anonymousId: ANON }, { send: true }).catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details).toEqual([{ path: "userId", issue: "user_or_email_required" }]);
    expect(api.requests).toHaveLength(0);
  });

  it("resolves disabled without a key, and rejects after shutdown()", async () => {
    const disabled = new Graytower({ disabled: true, baseUrl: BASE_URL });
    const eventId = createEventId();
    expect(
      await disabled.identify({ anonymousId: ANON, userId: "u", eventId }, { send: true }),
    ).toEqual({ status: "disabled", eventId, requestId: undefined });

    const { client } = setup();
    await client.shutdown();
    await expect(
      client.identify({ anonymousId: ANON, userId: "u" }, { send: true }),
    ).rejects.toMatchObject({ code: "client_shutdown" });
  });

  it("rejects with the key's AuthError when the events key is invalid", async () => {
    const { client } = setup({ apiKey: "not-a-key" });
    const error = await client
      .identify({ anonymousId: ANON, userId: "u" }, { send: true })
      .catch((e) => e);
    expect(error).toBeInstanceOf(AuthError);
  });
});
