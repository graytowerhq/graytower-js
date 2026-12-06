import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError, Graytower, ValidationError } from "../src/index.js";
import { ANON, BASE_URL, KEY, MockApi, setup, silentLogger } from "./helpers.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function construct(options: ConstructorParameters<typeof Graytower>[0]) {
  const logger = silentLogger();
  const errors: unknown[] = [];
  const api = new MockApi();
  let client: Graytower | undefined;
  expect(() => {
    client = new Graytower({
      fetch: api.fetch,
      logger,
      onError: (e) => errors.push(e),
      flushMode: "immediate",
      ...options,
    });
  }).not.toThrow();
  return { client: client as Graytower, logger, errors, api };
}

describe("constructor", () => {
  it.each([
    ["gtr_abc", "read analytics key"],
    ["gta_abc", "account token"],
    ["gtc_abc", "crawler hits key"],
    ["gtp_abc", "proxy secret"],
    ["pk_live_browser_write_key", "isn't a Graytower server key"],
  ])("never throws for a %s key, explains it, and turns events off", async (apiKey, phrase) => {
    const { client, logger, errors, api } = construct({ apiKey });
    expect(logger.lines.some((l) => l.level === "error" && l.message.includes(phrase))).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AuthError);
    expect((errors[0] as AuthError).code).toBe("invalid_api_key");

    client.track("account_created", { anonymousId: ANON });
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    await expect(client.send("account_created", { anonymousId: ANON })).rejects.toBeInstanceOf(
      AuthError,
    );
  });

  it("accepts live (gts_) and test (gtt_) keys", async () => {
    for (const apiKey of [KEY, "gtt_test_mode_key"]) {
      const { client, api, errors } = construct({ apiKey, baseUrl: BASE_URL });
      await client.send("account_created", { anonymousId: ANON });
      expect(errors).toHaveLength(0);
      expect(api.requests[0]?.headers.authorization).toBe(`Bearer ${apiKey}`);
    }
  });

  it("without a key, warns once, does nothing, and send() resolves as disabled", async () => {
    vi.stubEnv("GRAYTOWER_SERVER_EVENT_KEY", "");
    const { client, logger, api } = construct({});
    expect(logger.lines.filter((l) => l.level === "warn")).toHaveLength(1);
    client.track("account_created", { anonymousId: ANON });
    const result = await client.send("account_created", { anonymousId: ANON });
    expect(result.status).toBe("disabled");
    expect(result.eventId).toMatch(/^[0-9a-f-]{36}$/);
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
  });

  it("disabled: true is a silent no-op, payments included", async () => {
    const { client, logger, api } = construct({ apiKey: KEY, disabled: true });
    client.track("account_created", { anonymousId: ANON });
    expect((await client.send("account_created", { anonymousId: ANON })).status).toBe("disabled");
    expect(await client.payments.attribute({ paymentIntentId: "pi_1", visitorId: ANON })).toEqual({
      status: "disabled",
    });
    await vi.runAllTimersAsync();
    expect(api.requests).toHaveLength(0);
    expect(logger.lines).toHaveLength(0);
  });

  it("reads both keys from the environment variables the docs use", async () => {
    vi.stubEnv("GRAYTOWER_SERVER_EVENT_KEY", "gts_from_env");
    vi.stubEnv("GRAYTOWER_STRIPE_ATTRIBUTION_KEY", "gts_payments_from_env");
    const { client, api } = construct({ baseUrl: BASE_URL });
    await client.send("account_created", { anonymousId: ANON });
    await client.payments.attribute({ paymentIntentId: "pi_1", visitorId: ANON });
    expect(api.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer gts_from_env",
      "Bearer gts_payments_from_env",
    ]);
  });

  it("without a payments key, payments.attribute() rejects with AuthError and events still work", async () => {
    vi.stubEnv("GRAYTOWER_STRIPE_ATTRIBUTION_KEY", "");
    const { client, api } = construct({ apiKey: KEY, baseUrl: BASE_URL });
    const error = await client.payments
      .attribute({ paymentIntentId: "pi_1", visitorId: ANON })
      .catch((e) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect(error.code).toBe("missing_api_key");
    expect((await client.send("account_created", { anonymousId: ANON })).status).toBe("accepted");
    expect(api.requests).toHaveLength(1);
  });

  it("payments work without an events key", async () => {
    vi.stubEnv("GRAYTOWER_SERVER_EVENT_KEY", "");
    const { client } = construct({ paymentsApiKey: "gts_pay", baseUrl: BASE_URL });
    const result = await client.payments.attribute({ checkoutSessionId: "cs_1", userId: "u_1" });
    expect(result.status).toBe("attributed");
  });

  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:8787",
    "http://[::1]:4000",
    "https://proxy.example.com/graytower/",
  ])("accepts baseUrl %s", async (baseUrl) => {
    const { client, api, errors } = construct({ apiKey: KEY, baseUrl });
    await client.send("account_created", { anonymousId: ANON });
    expect(errors).toHaveLength(0);
    expect(api.requests[0]?.url).toBe(`${baseUrl.replace(/\/$/, "")}/api/v1/events`);
  });

  it.each([
    "http://graytower.app",
    "ftp://graytower.app",
    "not a url",
    "https://graytower.app?x=1",
  ])("never throws for baseUrl %s, and send() rejects with ValidationError", async (baseUrl) => {
    const { client, errors } = construct({ apiKey: KEY, baseUrl });
    expect(errors[0]).toBeInstanceOf(ValidationError);
    expect((errors[0] as ValidationError).code).toBe("invalid_config");
    const error = await client.send("account_created", { anonymousId: ANON }).catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    await expect(
      client.payments.attribute({ paymentIntentId: "pi_1", visitorId: ANON }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("allows other plain-http URLs only with allowInsecureHttp", async () => {
    const { client, errors } = construct({
      apiKey: KEY,
      baseUrl: "http://graytower.internal:8080",
      allowInsecureHttp: true,
    });
    expect(errors).toHaveLength(0);
    expect((await client.send("account_created", { anonymousId: ANON })).status).toBe("accepted");
  });

  it("never throws for invalid numbers or a bad flushMode", () => {
    for (const bad of [
      { flushAt: 0 },
      { flushAt: Number.NaN },
      { timeoutMs: -1 },
      { maxQueueSize: "x" as unknown as number },
      { flushMode: "sometimes" as "auto" },
    ]) {
      const { errors } = construct({ apiKey: KEY, ...bad });
      expect(errors[0]).toBeInstanceOf(ValidationError);
    }
  });

  it("never throws when called with nothing at all", () => {
    expect(() => new Graytower()).not.toThrow();
  });
});

describe("flush mode", () => {
  async function requestsAfterOneTrack(options: ConstructorParameters<typeof Graytower>[0]) {
    const { client, api } = setup({ flushMode: undefined, ...options });
    client.track("account_created", { anonymousId: ANON });
    await vi.advanceTimersByTimeAsync(1);
    return api.requests.length;
  }

  it("batches on a long-running server", async () => {
    expect(await requestsAfterOneTrack({})).toBe(0);
  });

  it.each(["AWS_LAMBDA_FUNCTION_NAME", "VERCEL", "NETLIFY", "K_SERVICE", "FUNCTION_TARGET"])(
    "sends right away when %s is set",
    async (name) => {
      vi.stubEnv(name, "1");
      expect(await requestsAfterOneTrack({})).toBe(1);
    },
  );

  it("flushMode overrides the detection both ways", async () => {
    vi.stubEnv("VERCEL", "1");
    expect(await requestsAfterOneTrack({ flushMode: "batched" })).toBe(0);
    vi.unstubAllEnvs();
    expect(await requestsAfterOneTrack({ flushMode: "immediate" })).toBe(1);
  });
});
