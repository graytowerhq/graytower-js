import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "./helpers.js";

const ID = "3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70";

/** What the mocked Next.js APIs do in the current test. */
const next = vi.hoisted(() => ({
  cookies: undefined as Record<string, string> | Error | undefined,
  tasks: [] as (() => unknown)[],
  outsideRequest: false,
}));

vi.mock("next/headers.js", () => ({
  cookies: async () => {
    if (next.cookies instanceof Error) throw next.cookies;
    const jar = next.cookies ?? {};
    return {
      get: (name: string) => (name in jar ? { name, value: jar[name] } : undefined),
      has: (name: string) => name in jar,
    };
  },
}));
vi.mock("next/server.js", () => ({
  after: (task: () => unknown) => {
    if (next.outsideRequest) throw new Error("`after` was called outside a request scope.");
    next.tasks.push(task);
  },
}));

const { createGraytowerNext, createNextProxy, getGraytower } = await import("../src/next.js");

/** Runs the after() tasks, as Next does once the response is sent. */
async function runAfter() {
  const tasks = next.tasks.splice(0);
  await Promise.all(tasks.map((task) => task()));
}

function operations(api: ReturnType<typeof setup>["api"]) {
  return api.requests.flatMap(
    (request) => (request.body as { operations?: Record<string, unknown>[] }).operations ?? [],
  );
}

beforeEach(() => {
  next.cookies = { _gt_id: ID };
  next.tasks = [];
  next.outsideRequest = false;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("@graytower/node/next", () => {
  it("track() reads the visitor from cookies() and sends through after()", async () => {
    const { client, api } = setup();
    const graytower = createGraytowerNext(client);
    await graytower.track("plan_selected", { params: { plan: "pro" } });
    expect(api.requests).toHaveLength(0);
    expect(next.tasks).toHaveLength(1);

    await runAfter();
    expect(operations(api)).toEqual([
      expect.objectContaining({ type: "plan_selected", anonymousId: ID, params: { plan: "pro" } }),
    ]);
  });

  it("identify() and signup() are queued and sent through after()", async () => {
    const { client, api } = setup();
    const graytower = createGraytowerNext(client);
    await expect(graytower.identify({ userId: "user_1" })).resolves.toBeUndefined();
    await expect(graytower.signup({ userId: "user_1", email: "a@example.com" })).resolves.toBe(
      undefined,
    );
    await runAfter();
    expect(operations(api).map((operation) => operation.anonymousId)).toEqual([ID, ID]);
  });

  it("send() and { send: true } send now and resolve with the answer", async () => {
    const { client, api } = setup();
    const graytower = createGraytowerNext(client);
    await expect(graytower.send("plan_selected")).resolves.toMatchObject({ status: "accepted" });
    await expect(graytower.signup({ userId: "user_1" }, { send: true })).resolves.toMatchObject({
      status: "accepted",
    });
    expect(api.requests).toHaveLength(2);
    expect(next.tasks).toHaveLength(0);
  });

  it("reads the visitor ID and builds cross-domain links", async () => {
    const graytower = createGraytowerNext(setup().client);
    await expect(graytower.visitorId()).resolves.toBe(ID);
    await expect(graytower.crossDomainUrl("https://example.net/pay")).resolves.toBe(
      `https://example.net/pay?_gt_vid=${ID}`,
    );
    next.cookies = {};
    await expect(graytower.visitorId()).resolves.toBeUndefined();
  });

  it("works outside a request: no visitor, no after(), and nothing thrown", async () => {
    // Next 16's own message.
    next.cookies = new Error(
      "`cookies` was called outside a request scope. Read more: https://nextjs.org/docs/messages/next-dynamic-api-wrong-context",
    );
    next.outsideRequest = true;
    const { client, api } = setup();
    const graytower = createGraytowerNext(client);
    await expect(graytower.visitorId()).resolves.toBeUndefined();
    await expect(graytower.track("nightly_report", { userId: "user_1" })).resolves.toBeUndefined();
    await client.flush();
    expect(operations(api)).toEqual([
      expect.objectContaining({ type: "nightly_report", userId: "user_1" }),
    ]);
  });

  it("recognizes the out-of-request error by its docs link too", async () => {
    next.cookies = new Error("See https://nextjs.org/docs/messages/next-dynamic-api-wrong-context");
    const graytower = createGraytowerNext(setup().client);
    await expect(graytower.visitorId()).resolves.toBeUndefined();
  });

  it("lets every other error through: Next's control flow, and anything else", async () => {
    const graytower = createGraytowerNext(setup().client);
    const dynamic = Object.assign(new Error("Dynamic server usage"), {
      digest: "DYNAMIC_SERVER_USAGE",
    });
    const postpone = Object.assign(new Error("postponed"), {
      $$typeof: Symbol.for("react.postpone"),
    });
    for (const error of [dynamic, postpone, new Error("cookies() inside 'use cache'")]) {
      next.cookies = error;
      await expect(graytower.track("x")).rejects.toBe(error);
    }
  });

  it("creates the client from a function on first use", async () => {
    const { client } = setup();
    const factory = vi.fn(() => client);
    const graytower = createGraytowerNext(factory);
    expect(factory).not.toHaveBeenCalled();
    await graytower.track("a");
    await graytower.track("b");
    expect(graytower.client).toBe(client);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("shares one client per process, on globalThis", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const key = Symbol.for("@graytower/node/next");
    const store = globalThis as { [key]?: unknown };
    delete store[key];
    try {
      const first = getGraytower();
      expect(getGraytower()).toBe(first);
      expect(store[key]).toBe(first);
    } finally {
      delete store[key];
    }
  });
});

describe("createNextProxy()", () => {
  const SECRET = `gtp_${"a".repeat(43)}`;

  function nextProxy(options: Partial<Parameters<typeof createNextProxy>[0]> = {}) {
    const forwarded: { url: string; headers: Record<string, string> }[] = [];
    const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const proxy = createNextProxy({
      prefix: "/e",
      secret: SECRET,
      logger,
      fetch: async (url, init) => {
        forwarded.push({ url, headers: Object.fromEntries(new Headers(init.headers).entries()) });
        return new Response("/* tracker */", {
          headers: { "cache-control": "public, max-age=60" },
        });
      },
      ...options,
    } as Parameters<typeof createNextProxy>[0]);
    return { proxy, forwarded, logger };
  }

  it("serves the tracker's paths under the prefix", async () => {
    const { proxy, forwarded } = nextProxy();
    const response = await proxy(new Request("https://example.com/e/js/script.js"));
    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe("/* tracker */");
    expect(forwarded[0]?.url).toBe("https://graytower.app/js/script.js");
  });

  it("resolves to undefined for everything else, so the app's proxy carries on", async () => {
    const { proxy, forwarded } = nextProxy();
    for (const path of ["/", "/dashboard", "/e", "/e/other", "/js/script.js", "/x/js/script.js"]) {
      await expect(proxy(new Request(`https://example.com${path}`))).resolves.toBeUndefined();
    }
    expect(forwarded).toHaveLength(0);
    expect(proxy.matches("https://example.com/e/api/collect")).toBe(true);
    expect(proxy.matches("https://example.com/api/collect")).toBe(false);
  });

  it("accepts the prefix with or without slashes", async () => {
    for (const prefix of ["e", "/e/", "//e"]) {
      const { proxy } = nextProxy({ prefix });
      expect(proxy.matches("https://example.com/e/js/stripe.js")).toBe(true);
    }
  });

  it("forwards the visitor's IP from Vercel's x-real-ip", async () => {
    vi.stubEnv("VERCEL", "1");
    try {
      const { proxy, forwarded } = nextProxy();
      await proxy(
        new Request("https://example.com/e/api/collect", {
          method: "POST",
          headers: { "x-real-ip": "203.0.113.7", "x-vercel-ip-country": "DE" },
          body: "{}",
        }),
      );
      expect(forwarded[0]?.headers).toMatchObject({
        "x-graytower-proxy-secret": SECRET,
        "x-graytower-client-ip": "203.0.113.7",
        "x-graytower-client-country": "DE",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("without a prefix, serves nothing and logs once instead of throwing", async () => {
    const { proxy, forwarded, logger } = nextProxy({ prefix: undefined as never });
    await expect(proxy(new Request("https://example.com/js/script.js"))).resolves.toBeUndefined();
    await expect(proxy(new Request("https://example.com/e/js/script.js"))).resolves.toBe(undefined);
    expect(forwarded).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error.mock.calls[0]?.[0]).toContain("needs a prefix");
  });
});
