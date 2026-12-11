import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETRY_RULES } from "../src/generated/contract.js";
import { createEventId, type GraytowerError } from "../src/index.js";
import { ANON, json, setup } from "./helpers.js";

const specPath = fileURLToPath(new URL("../../../openapi/v1.json", import.meta.url));
const spec = JSON.parse(readFileSync(specPath, "utf8"));

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ ...spec, $id: "openapi.json" });

function validator(name: string) {
  const validate = ajv.getSchema(`openapi.json#/components/schemas/${name}`);
  if (!validate) throw new Error(`No schema ${name}`);
  return (value: unknown) => {
    const ok = validate(value);
    return ok ? [] : (validate.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
  };
}

const validEvent = validator("EventRequest");
const validBatch = validator("BatchRequest");
const validAttribution = validator("PaymentAttributionRequest");
const validIdentify = validator("IdentifyOperation");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the generated contract", () => {
  it("is up to date with openapi/v1.json", () => {
    const script = fileURLToPath(new URL("../scripts/generate-contract.mjs", import.meta.url));
    expect(() =>
      execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" }),
    ).not.toThrow();
  });

  it("has a retry rule for every documented error code", () => {
    for (const code of spec.components.schemas.Error.properties.error.properties.code.enum) {
      expect(RETRY_RULES).toHaveProperty(code);
    }
  });
});

describe("every request the SDK builds matches the spec", () => {
  const eventInputs = [
    { anonymousId: ANON },
    { anonymousId: ANON, params: { plan: "pro", seats: "3", empty: "" } },
    { anonymousId: ANON, occurredAt: new Date() },
    { anonymousId: ANON, occurredAt: "2026-12-06T10:00:00+02:00", eventId: createEventId() },
    { anonymousId: "00000000-0000-0000-0000-000000000000" },
    { userId: "user_42" },
    { userId: " user_42 ", params: { plan: "pro" } },
    { anonymousId: ANON, userId: "user_42" },
  ];
  /** Your own names, and the lifecycle names with their fixed params. */
  const names = ["account_created", "trial_started", "free_trial"] as const;

  it("single events", async () => {
    const { client, api } = setup();
    for (const name of names) {
      for (const input of eventInputs) {
        const params = name === "account_created" ? input.params : input.params && { plan: "pro" };
        await client.send(name, { ...input, params } as never);
      }
    }
    expect(api.requests).toHaveLength(eventInputs.length * names.length);
    for (const request of api.requests) expect(validEvent(request.body)).toEqual([]);
  });

  it("batches", async () => {
    const { client, api } = setup({ flushAt: 1000 });
    for (let i = 0; i < 120; i++) {
      client.track("plan_upgraded", eventInputs[i % eventInputs.length] as never);
    }
    await client.flush();
    expect(api.requests).toHaveLength(2);
    for (const request of api.requests) expect(validBatch(request.body)).toEqual([]);
  });

  const identifyInputs = [
    { anonymousId: ANON, userId: "user_42" },
    { anonymousId: ANON, email: "ada@example.com" },
    { anonymousId: ANON, userId: " u ", email: "ada@example.com", occurredAt: new Date() },
    {
      anonymousId: ANON,
      userId: "u",
      eventId: createEventId(),
      occurredAt: "2026-12-06T10:00:00Z",
    },
  ];

  it("identify calls", async () => {
    const { client, api } = setup();
    for (const input of identifyInputs) await client.identify(input, { send: true });
    expect(api.requests).toHaveLength(identifyInputs.length);
    for (const request of api.requests) expect(validIdentify(request.body)).toEqual([]);
  });

  it("signups", async () => {
    const { client, api } = setup();
    for (const input of identifyInputs) await client.signup(input, { send: true });
    expect(api.requests).toHaveLength(identifyInputs.length);
    for (const request of api.requests) expect(validEvent(request.body)).toEqual([]);
  });

  it("batches that mix events, trials, signups and identify calls", async () => {
    const { client, api } = setup({ flushAt: 1000 });
    for (let i = 0; i < 20; i++) {
      client.track("plan_upgraded", eventInputs[i % eventInputs.length] as never);
      client.track("trial_started", { userId: "user_42", params: { plan: "pro" } });
      client.identify(identifyInputs[i % identifyInputs.length] as never);
      client.signup(identifyInputs[i % identifyInputs.length] as never);
    }
    await client.flush();
    expect(api.requests).toHaveLength(1);
    expect(validBatch(api.requests[0]?.body)).toEqual([]);
  });

  it("payment attributions", async () => {
    const { client, api } = setup();
    const inputs = [
      { paymentIntentId: "pi_3QxYzAbCdEfGhIjK", visitorId: ANON },
      { checkoutSessionId: "cs_test_a1B2c3", userId: "user_42" },
      { paymentIntentId: "pi_1", visitorId: ANON, userId: " u " },
    ];
    for (const input of inputs) await client.payments.attribute(input);
    for (const request of api.requests) expect(validAttribution(request.body)).toEqual([]);
  });
});

interface Example {
  path: string;
  status: number;
  name: string;
  body: Record<string, unknown>;
}

function documentedExamples(): Example[] {
  const examples: Example[] = [];
  for (const [path, item] of Object.entries<Record<string, unknown>>(spec.paths)) {
    const responses = (item.post as { responses: Record<string, Record<string, unknown>> })
      .responses;
    for (const [status, response] of Object.entries<Record<string, unknown>>(responses)) {
      const content = (response.content as Record<string, Record<string, unknown>>)[
        "application/json"
      ];
      if (!content) continue;
      if (content.example) {
        examples.push({
          path,
          status: Number(status),
          name: "example",
          body: content.example as Example["body"],
        });
      }
      for (const [name, example] of Object.entries<{ value: Example["body"] }>(
        (content.examples as Record<string, { value: Example["body"] }>) ?? {},
      )) {
        examples.push({ path, status: Number(status), name, body: example.value });
      }
    }
  }
  return examples;
}

/** Endpoints another package in this repository calls: @graytower/crawlers tests its own. */
const OTHER_PACKAGES = new Set(["/api/v1/crawler-hits"]);

describe("every documented response is read correctly", () => {
  const all = documentedExamples();
  const examples = all.filter((e) => !OTHER_PACKAGES.has(e.path));

  it("covers every endpoint and error code", () => {
    expect(new Set(examples.map((e) => e.path))).toEqual(
      new Set(Object.keys(spec.paths).filter((path) => !OTHER_PACKAGES.has(path))),
    );
    const codes = new Set(
      all.flatMap((e) => (e.status >= 400 ? [(e.body.error as { code: string }).code] : [])),
    );
    expect([...codes].sort()).toEqual(Object.keys(RETRY_RULES).sort());
  });

  for (const example of examples) {
    it(`${example.path} ${example.status} ${example.name}`, async () => {
      const { client, api, errors } = setup();
      api.handler = () => json(example.status, example.body);
      const error = example.body.error as { code: string; requestId: string } | undefined;
      const retryable = error
        ? RETRY_RULES[error.code as keyof typeof RETRY_RULES] !== "permanent"
        : false;

      if (example.path === "/api/v1/events/batch") {
        const results =
          (example.body.data as { results?: { eventId: string }[] } | undefined)?.results ?? [];
        const ids = results.length > 0 ? results.map((r) => r.eventId) : [createEventId()];
        for (const eventId of ids) client.track("account_created", { anonymousId: ANON, eventId });
        const flushed = client.flush({ timeoutMs: 100 });
        await vi.advanceTimersByTimeAsync(100);
        await flushed;
        if (example.status === 202) {
          expect(client.stats()).toMatchObject({
            deliveredEvents: 2,
            rejectedEvents: 1,
            queued: 0,
          });
          expect(errors.map((e) => e.code)).toEqual(["invalid_payload"]);
        } else if (retryable) {
          // Kept for a retry (or dropped only when quota can't come back within the budget).
          if (error?.code !== "quota_exceeded") expect(client.stats().queued).toBe(ids.length);
        } else {
          expect(errors[0]?.code).toBe(error?.code);
          expect(errors[0]?.requestId).toBe(error?.requestId);
        }
        return;
      }

      const eventId =
        (example.body.data as { eventId?: string } | undefined)?.eventId ?? createEventId();
      const call =
        example.path === "/api/v1/events"
          ? client.send("account_created", { anonymousId: ANON, eventId })
          : example.path === "/api/v1/identify"
            ? client.identify({ anonymousId: ANON, userId: "user_42", eventId }, { send: true })
            : client.payments.attribute({
                paymentIntentId: "pi_3QxYzAbCdEfGhIjK",
                visitorId: ANON,
              });
      const settled = call.then(
        (value) => ({ value }),
        (reason: GraytowerError) => ({ reason }),
      );
      await vi.advanceTimersByTimeAsync(5000);
      const outcome = await settled;

      if (example.status < 300) {
        expect("value" in outcome).toBe(true);
        expect((outcome as { value: { status: string } }).value.status).toMatch(
          /accepted|attributed|conflict/,
        );
      } else {
        expect("reason" in outcome).toBe(true);
        const reason = (outcome as { reason: GraytowerError }).reason;
        expect(reason.code).toBe(error?.code);
        expect(reason.requestId).toBe(error?.requestId);
        expect(reason.retryable).toBe(retryable);
        expect(reason.status).toBe(example.status);
      }
    });
  }
});
