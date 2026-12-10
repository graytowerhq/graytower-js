import { afterEach, describe, expect, it, vi } from "vitest";
import { createProxy, PROXY_PATHS, type ProxyOptions } from "../src/proxy.js";
import { silentLogger } from "./helpers.js";

const SECRET = `gtp_${"a".repeat(43)}`;
const SITE = "https://example.com";

interface Forwarded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A proxy whose upstream is a recording fake. */
function setup(options: ProxyOptions = {}, answer?: (forwarded: Forwarded) => Response) {
  const forwarded: Forwarded[] = [];
  const logger = silentLogger();
  const proxy = createProxy({
    secret: SECRET,
    logger,
    fetch: async (input, init) => {
      const request: Forwarded = {
        url: input,
        method: init.method ?? "GET",
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: init.body ? new TextDecoder().decode(init.body as ArrayBuffer) : undefined,
      };
      forwarded.push(request);
      return answer?.(request) ?? new Response("ok", { status: 200 });
    },
    ...options,
  });
  return { proxy, forwarded, logger };
}

function collect(headers: Record<string, string> = {}, path = "/_e/api/collect") {
  return new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { "content-type": "text/plain", ...headers },
    body: '{"writeKey":"k"}',
  });
}

function onVercel() {
  vi.stubEnv("VERCEL", "1");
}
function onWorkers() {
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("which requests it forwards", () => {
  it("forwards exactly the tracker's paths, as Graytower lists them", async () => {
    expect(Object.keys(PROXY_PATHS)).toEqual([
      "/js/script.js",
      "/js/script.cookieless.js",
      "/js/stripe.js",
      "/api/collect",
      "/api/stripe/attribution",
    ]);
    const { proxy, forwarded } = setup();
    for (const path of ["/js/script.js", "/js/script.cookieless.js", "/js/stripe.js"]) {
      expect((await proxy(new Request(`${SITE}/_e${path}?v=2`))).status).toBe(200);
    }
    expect(forwarded.map((request) => request.url)).toEqual([
      "https://graytower.app/js/script.js?v=2",
      "https://graytower.app/js/script.cookieless.js?v=2",
      "https://graytower.app/js/stripe.js?v=2",
    ]);
  });

  it("answers 404 for anything else, without forwarding it", async () => {
    const { proxy, forwarded } = setup();
    for (const path of [
      "/_e/",
      "/_e/dashboard",
      "/_e/api/v1/events",
      "/_e/js/other.js",
      "/_e/api/collect/extra",
      "/_e/api/collectx",
    ]) {
      expect((await proxy(new Request(`${SITE}${path}`))).status).toBe(404);
    }
    expect(forwarded).toHaveLength(0);
  });

  it("answers 405 for a method the path doesn't take", async () => {
    const { proxy, forwarded } = setup();
    const script = await proxy(new Request(`${SITE}/_e/js/script.js`, { method: "POST" }));
    expect(script.status).toBe(405);
    expect(script.headers.get("allow")).toBe("GET, HEAD");
    const api = await proxy(new Request(`${SITE}/_e/api/collect`));
    expect(api.status).toBe(405);
    expect(api.headers.get("allow")).toBe("POST, OPTIONS");
    expect(forwarded).toHaveLength(0);
  });

  it("serves only under its prefix when one is set", async () => {
    const { proxy } = setup({ prefix: "/_e/" });
    expect((await proxy(new Request(`${SITE}/_e/js/script.js`))).status).toBe(200);
    expect((await proxy(new Request(`${SITE}/js/script.js`))).status).toBe(404);
    expect((await proxy(new Request(`${SITE}/other/js/script.js`))).status).toBe(404);
    expect(proxy.matches(`${SITE}/_e/api/collect`)).toBe(true);
    expect(proxy.matches(new URL(`${SITE}/x/api/collect`))).toBe(false);
    expect(proxy.matches(new Request(`${SITE}/_e/js/stripe.js`))).toBe(true);
    expect(proxy.matches("/_e/js/nope.js")).toBe(false);
  });

  it("uses a custom baseUrl", async () => {
    const { proxy, forwarded } = setup({ baseUrl: "https://staging.graytower.test/" });
    await proxy(new Request(`${SITE}/js/script.js`));
    expect(forwarded[0]?.url).toBe("https://staging.graytower.test/js/script.js");
  });
});

describe("what it sends to Graytower", () => {
  it("forwards the body and the visitor's user agent, origin, and referer", async () => {
    onVercel();
    const { proxy, forwarded } = setup();
    const response = await proxy(
      collect({
        "x-real-ip": "203.0.113.7",
        "user-agent": "Mozilla/5.0 Firefox",
        origin: SITE,
        referer: `${SITE}/pricing`,
      }),
    );
    expect(response.status).toBe(200);
    expect(forwarded[0]).toMatchObject({
      url: "https://graytower.app/api/collect",
      method: "POST",
      body: '{"writeKey":"k"}',
      headers: {
        "user-agent": "Mozilla/5.0 Firefox",
        origin: SITE,
        referer: `${SITE}/pricing`,
        "content-type": "text/plain",
        "x-graytower-proxy-secret": SECRET,
        "x-graytower-client-ip": "203.0.113.7",
      },
    });
  });

  it("never forwards cookies or credentials", async () => {
    onVercel();
    const { proxy, forwarded } = setup();
    await proxy(
      collect({
        "x-real-ip": "203.0.113.7",
        cookie: "session=secret; _gt_id=x",
        authorization: "Bearer token",
        "x-api-key": "k",
      }),
    );
    expect(Object.keys(forwarded[0]?.headers ?? {})).not.toEqual(
      expect.arrayContaining(["cookie"]),
    );
    expect(forwarded[0]?.headers).not.toHaveProperty("cookie");
    expect(forwarded[0]?.headers).not.toHaveProperty("authorization");
    expect(forwarded[0]?.headers).not.toHaveProperty("x-api-key");
  });

  it("ignores Graytower headers the browser sent", async () => {
    onVercel();
    const { proxy, forwarded } = setup();
    await proxy(
      collect({
        "x-real-ip": "203.0.113.7",
        "x-graytower-client-ip": "198.51.100.1",
        "x-graytower-proxy-secret": `gtp_${"b".repeat(43)}`,
        "x-graytower-client-country": "KP",
      }),
    );
    expect(forwarded[0]?.headers).toMatchObject({
      "x-graytower-client-ip": "203.0.113.7",
      "x-graytower-proxy-secret": SECRET,
    });
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-client-country");
  });

  it("sends the secret only with collector requests, never with scripts", async () => {
    onVercel();
    const { proxy, forwarded } = setup();
    await proxy(new Request(`${SITE}/js/script.js`, { headers: { "x-real-ip": "203.0.113.7" } }));
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-proxy-secret");
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-client-ip");
  });

  it("refuses bodies over 256 KB without forwarding them", async () => {
    const { proxy, forwarded } = setup();
    const big = new Request(`${SITE}/api/collect`, {
      method: "POST",
      body: "x".repeat(256 * 1024 + 1),
    });
    expect((await proxy(big)).status).toBe(413);
    expect(forwarded).toHaveLength(0);
  });
});

describe("the visitor's IP", () => {
  it("trusts no header off a known platform, and asks for one", async () => {
    const { proxy, forwarded, logger } = setup();
    await proxy(collect({ "x-real-ip": "203.0.113.7", "cf-connecting-ip": "203.0.113.8" }));
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-client-ip");
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-proxy-secret");
    expect(logger.lines).toEqual([
      expect.objectContaining({ level: "error", message: expect.stringContaining("clientIp") }),
    ]);
  });

  it("reads x-real-ip on Vercel, cf-connecting-ip on Workers, and Netlify's header", async () => {
    onVercel();
    let { proxy, forwarded } = setup();
    await proxy(collect({ "x-real-ip": "203.0.113.7", "cf-connecting-ip": "198.51.100.1" }));
    expect(forwarded[0]?.headers["x-graytower-client-ip"]).toBe("203.0.113.7");
    vi.unstubAllEnvs();

    onWorkers();
    ({ proxy, forwarded } = setup());
    await proxy(collect({ "x-real-ip": "198.51.100.1", "cf-connecting-ip": "2001:db8::7" }));
    expect(forwarded[0]?.headers["x-graytower-client-ip"]).toBe("2001:db8::7");
    vi.unstubAllGlobals();

    vi.stubEnv("NETLIFY", "true");
    ({ proxy, forwarded } = setup());
    await proxy(collect({ "x-nf-client-connection-ip": "203.0.113.9" }));
    expect(forwarded[0]?.headers["x-graytower-client-ip"]).toBe("203.0.113.9");
  });

  it("takes the IP from the handler's info or the clientIp option first", async () => {
    onVercel();
    const { proxy, forwarded } = setup({ clientIp: () => "198.51.100.2" });
    await proxy(collect({ "x-real-ip": "203.0.113.7" }));
    await proxy(collect({ "x-real-ip": "203.0.113.7" }), { clientIp: "[2001:db8::1]" });
    expect(forwarded.map((request) => request.headers["x-graytower-client-ip"])).toEqual([
      "198.51.100.2",
      "2001:db8::1",
    ]);
  });

  it("drops anything that isn't one IP address", async () => {
    for (const ip of [
      "203.0.113.7, 10.0.0.1",
      "999.1.1.1",
      "localhost",
      "1.2.3.4:80",
      "[2001:db8::1]:443",
      "2001:db8::1::2",
      "1:2:3:4:5:6:7",
      "fe80::1%eth0",
      "",
    ]) {
      const { proxy, forwarded } = setup();
      await proxy(collect(), { clientIp: ip });
      expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-client-ip");
    }
  });
});

describe("the visitor's location", () => {
  it("forwards Vercel's geo headers", async () => {
    onVercel();
    const { proxy, forwarded } = setup();
    await proxy(
      collect({
        "x-real-ip": "203.0.113.7",
        "x-vercel-ip-country": "DE",
        "x-vercel-ip-country-region": "HE",
        "x-vercel-ip-city": "Frankfurt%20am%20Main",
      }),
    );
    expect(forwarded[0]?.headers).toMatchObject({
      "x-graytower-client-country": "DE",
      "x-graytower-client-region": "HE",
      "x-graytower-client-city": "Frankfurt%20am%20Main",
    });
  });

  it("forwards Cloudflare's request.cf, percent-encoding the city", async () => {
    onWorkers();
    const { proxy, forwarded } = setup();
    const request = collect({ "cf-connecting-ip": "203.0.113.7" });
    Object.defineProperty(request, "cf", {
      value: { country: "BR", regionCode: "SP", city: "São Paulo" },
    });
    await proxy(request);
    expect(forwarded[0]?.headers).toMatchObject({
      "x-graytower-client-country": "BR",
      "x-graytower-client-region": "SP",
      "x-graytower-client-city": "S%C3%A3o%20Paulo",
    });
  });

  it("takes geo from the handler's info and drops malformed values", async () => {
    const { proxy, forwarded } = setup();
    await proxy(collect(), {
      clientIp: "203.0.113.7",
      geo: { country: "Germany", region: "HE", city: "Berlin" },
    });
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-client-country");
    expect(forwarded[0]?.headers).toMatchObject({
      "x-graytower-client-region": "HE",
      "x-graytower-client-city": "Berlin",
    });
  });
});

describe("what it returns to the browser", () => {
  it("returns scripts with Graytower's caching, and nothing it shouldn't", async () => {
    const { proxy } = setup(
      {},
      () =>
        new Response("/* tracker */", {
          headers: {
            "content-type": "application/javascript",
            "cache-control": "public, max-age=3600",
            etag: '"v1"',
            "set-cookie": "a=b",
            "content-encoding": "gzip",
            "content-length": "13",
          },
        }),
    );
    const response = await proxy(new Request(`${SITE}/js/script.js`));
    expect(await response.text()).toBe("/* tracker */");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("etag")).toBe('"v1"');
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-encoding")).toBeNull();
  });

  it("never lets the collector's answers be cached", async () => {
    const { proxy } = setup(
      {},
      () => new Response(null, { status: 204, headers: { "cache-control": "public, max-age=60" } }),
    );
    const response = await proxy(collect(), { clientIp: "203.0.113.7" });
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("passes conditional requests through, and HEAD without a body", async () => {
    const { proxy, forwarded } = setup({}, (request) =>
      request.headers["if-none-match"]
        ? new Response(null, { status: 304 })
        : new Response("body", { status: 200 }),
    );
    const cached = await proxy(
      new Request(`${SITE}/js/script.js`, { headers: { "if-none-match": '"v1"' } }),
    );
    expect(cached.status).toBe(304);
    const head = await proxy(new Request(`${SITE}/js/script.js`, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(forwarded[1]?.method).toBe("HEAD");
  });

  it("passes rate limits and errors through", async () => {
    const { proxy } = setup(
      {},
      () =>
        new Response('{"error":"rate_limited"}', {
          status: 429,
          headers: { "retry-after": "30", "content-type": "application/json" },
        }),
    );
    const response = await proxy(collect(), { clientIp: "203.0.113.7" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(await response.json()).toEqual({ error: "rate_limited" });
  });
});

describe("misconfiguration and failures", () => {
  it("without a secret, logs once and keeps serving", async () => {
    vi.stubEnv("GRAYTOWER_PROXY_SECRET", "");
    const { proxy, forwarded, logger } = setup({ secret: undefined });
    expect((await proxy(new Request(`${SITE}/js/script.js`))).status).toBe(200);
    expect((await proxy(collect(), { clientIp: "203.0.113.7" })).status).toBe(200);
    expect(forwarded[1]?.headers).not.toHaveProperty("x-graytower-proxy-secret");
    expect(forwarded[1]?.headers).not.toHaveProperty("x-graytower-client-ip");
    expect(logger.lines).toEqual([
      expect.objectContaining({
        level: "error",
        message: expect.stringContaining("GRAYTOWER_PROXY_SECRET"),
      }),
    ]);
  });

  it("reads GRAYTOWER_PROXY_SECRET, and refuses one that isn't a gtp_ secret", async () => {
    vi.stubEnv("GRAYTOWER_PROXY_SECRET", SECRET);
    let { proxy, forwarded } = setup({ secret: undefined });
    await proxy(collect(), { clientIp: "203.0.113.7" });
    expect(forwarded[0]?.headers["x-graytower-proxy-secret"]).toBe(SECRET);

    const wrong = setup({ secret: "gts_server_event_key" });
    ({ proxy, forwarded } = wrong);
    await proxy(collect(), { clientIp: "203.0.113.7" });
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-proxy-secret");
    expect(wrong.logger.lines[0]?.message).toContain("isn't a gtp_ secret");
  });

  it("warns when Graytower doesn't trust the secret, and hides the header", async () => {
    const { proxy, logger } = setup(
      {},
      () => new Response(null, { status: 204, headers: { "x-graytower-proxy": "untrusted" } }),
    );
    const first = await proxy(collect(), { clientIp: "203.0.113.7" });
    await proxy(collect(), { clientIp: "203.0.113.7" });
    expect(first.headers.get("x-graytower-proxy")).toBeNull();
    expect(logger.lines).toEqual([
      expect.objectContaining({
        level: "warn",
        message: expect.stringContaining("Developer settings"),
      }),
    ]);
  });

  it("answers 502 when Graytower can't be reached, and never throws", async () => {
    const { proxy, logger } = setup({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const response = await proxy(new Request(`${SITE}/js/script.js`));
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(logger.lines[0]?.message).toContain("couldn't reach Graytower");
  });

  it("gives up after timeoutMs", async () => {
    const { proxy } = setup({
      timeoutMs: 20,
      fetch: (_input, init) =>
        new Promise((_, reject) => {
          (init.signal as AbortSignal).addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    });
    expect((await proxy(new Request(`${SITE}/js/script.js`))).status).toBe(502);
  });

  it("doesn't throw on a request it can't read", async () => {
    const { proxy } = setup();
    const broken = {
      get url(): never {
        throw new Error("boom");
      },
    };
    expect((await proxy(broken as never)).status).toBe(502);
  });
});

describe("IP address forms the collector accepts", () => {
  it("keeps every valid IPv4 and IPv6 form", async () => {
    for (const ip of [
      "203.0.113.7",
      "0.0.0.0",
      "2001:db8::7",
      "::1",
      "::",
      "2001:db8:0:0:0:0:0:1",
      "::ffff:203.0.113.7",
      "64:ff9b::192.0.2.33",
    ]) {
      const { proxy, forwarded } = setup();
      await proxy(collect(), { clientIp: ip });
      expect(forwarded[0]?.headers["x-graytower-client-ip"]).toBe(ip);
    }
  });
});
