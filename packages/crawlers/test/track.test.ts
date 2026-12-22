import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanIp } from "../src/core.js";
import { crawlerRequest, GPTBOT, KEY, load, mockApi, refusal, specErrors } from "./helpers.js";

/** A waitUntil that collects what it's given, so a test can wait for delivery. */
function context() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (promise: Promise<unknown>) => void pending.push(promise) },
    done: () => Promise.all(pending),
    pending,
  };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("trackCrawler", () => {
  it("sends one spec-valid hit with the facts only", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const { ctx, done } = context();
    trackCrawler(
      crawlerRequest("https://example.com/blog/post?utm_source=x#top", {
        accept: "text/html,*/*;q=0.8",
        cookie: "session=secret",
        origin: "https://example.com",
      }),
      { key: KEY, ctx, response: { status: 404 }, clientIp: "20.171.207.130" },
    );
    await done();

    expect(api.sent).toHaveLength(1);
    const [hit] = api.sent;
    expect(hit?.url).toBe("https://graytower.app/api/v1/crawler-hits");
    expect(hit?.body).toEqual({
      key: KEY,
      url: "https://example.com/blog/post",
      method: "GET",
      userAgent: GPTBOT,
      accept: "html",
      ip: "20.171.207.130",
      status: 404,
    });
    expect(specErrors(hit?.body)).toEqual([]);
    expect(hit?.headers.get("content-type")).toBe("application/json");
    expect(hit?.headers.get("user-agent")).toMatch(/^@graytower\/crawlers\/\S+$/);
    expect(hit?.headers.has("origin")).toBe(false);
    expect(hit?.headers.has("cookie")).toBe(false);
    expect(hit?.headers.has("authorization")).toBe(false);
    expect(hit?.init.redirect).toBe("manual");
    expect(hit?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("gives each hit 5 seconds, longer than the API's wait for a cold website lookup", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { trackCrawler } = await load();
    mockApi();
    trackCrawler(crawlerRequest(), { key: KEY });
    expect(timeout).toHaveBeenCalledWith(5000);
  });

  it("never sends people's requests, or anything but GET and HEAD", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const chrome =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    trackCrawler(crawlerRequest(undefined, { "user-agent": chrome }), { key: KEY });
    trackCrawler(crawlerRequest(undefined, {}, "POST"), { key: KEY });
    trackCrawler(crawlerRequest("https://example.com/_next/static/app.js"), { key: KEY });
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("sends the token, uses baseUrl, and works without ctx", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    trackCrawler(crawlerRequest(), {
      key: KEY,
      token: `gtc_${"t".repeat(43)}`,
      baseUrl: "http://127.0.0.1:8787/",
    });
    await vi.waitFor(() => expect(api.sent).toHaveLength(1));
    expect(api.sent[0]?.url).toBe("http://127.0.0.1:8787/api/v1/crawler-hits");
    expect(api.sent[0]?.headers.get("authorization")).toBe(`Bearer gtc_${"t".repeat(43)}`);
  });

  it("uses publicOrigin for url and targetUri alike", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const { ctx, done } = context();
    trackCrawler(
      crawlerRequest("http://internal:3000/docs/a?page=2", {
        "signature-agent": '"https://chatgpt.com"',
        "signature-input": 'sig1=("@authority" "@path");created=1;keyid="k";tag="web-bot-auth"',
        signature: "sig1=:abc=:",
      }),
      { key: KEY, ctx, publicOrigin: "https://example.com" },
    );
    await done();
    const body = api.sent[0]?.body;
    expect(body?.url).toBe("https://example.com/docs/a");
    expect(body?.signature).toEqual({
      agent: '"https://chatgpt.com"',
      input: 'sig1=("@authority" "@path");created=1;keyid="k";tag="web-bot-auth"',
      signature: "sig1=:abc=:",
      targetUri: "https://example.com/docs/a?page=2",
    });
    expect(specErrors(body)).toEqual([]);
  });

  it("sends a Markdown request from a browser user agent as accept: markdown", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const { ctx, done } = context();
    trackCrawler(
      crawlerRequest("https://example.com/", {
        "user-agent": "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15",
        accept: "text/markdown, text/html;q=0.5",
      }),
      { key: KEY, ctx },
    );
    await done();
    expect(api.sent[0]?.body.accept).toBe("markdown");
  });

  it("refuses a malformed key locally, once, without sending", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    for (const key of ["gt_abc", `${KEY}x`, ""]) trackCrawler(crawlerRequest(), { key });
    expect(api.fetch).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("skips Vercel previews unless the environment is listed", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    vi.stubEnv("VERCEL_ENV", "preview");
    trackCrawler(crawlerRequest(), { key: KEY });
    expect(api.fetch).not.toHaveBeenCalled();
    const { ctx, done } = context();
    trackCrawler(crawlerRequest(), { key: KEY, ctx, environments: ["production", "preview"] });
    await done();
    expect(api.sent).toHaveLength(1);
  });

  describe("on a production deployment's generated Vercel address", () => {
    const GENERATED = "shop-abc123-team.vercel.app";
    const onGenerated = `https://${GENERATED}/blog`;
    const send = async (url: string, options = {}) => {
      const { trackCrawler } = await load();
      const api = mockApi();
      const { ctx, done } = context();
      trackCrawler(crawlerRequest(url), { key: KEY, ctx, ...options });
      await done();
      return api.sent.map((hit) => hit.body.url);
    };
    beforeEach(() => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("VERCEL_URL", GENERATED);
    });

    it("sends nothing", async () => {
      expect(await send(onGenerated)).toEqual([]);
    });

    it("still sends hits on the site's own domains, a project's vercel.app one included", async () => {
      for (const url of ["https://example.com/blog", "https://shop.vercel.app/blog"]) {
        expect(await send(url)).toEqual([url]);
      }
    });

    it("sends them when publicOrigin says what the public address is", async () => {
      expect(await send(onGenerated, { publicOrigin: "https://example.com" })).toEqual([
        "https://example.com/blog",
      ]);
    });

    it("leaves previews to the environments option", async () => {
      vi.stubEnv("VERCEL_ENV", "preview");
      expect(await send(onGenerated, { environments: ["preview"] })).toEqual([onGenerated]);
    });

    it("sends them when Vercel's system variables aren't exposed", async () => {
      vi.stubEnv("VERCEL_URL", undefined);
      expect(await send(onGenerated)).toEqual([onGenerated]);
    });
  });

  it("reads the IP from x-real-ip on Vercel only", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const run = async () => {
      const { ctx, done } = context();
      trackCrawler(crawlerRequest(undefined, { "x-real-ip": "20.171.207.130" }), { key: KEY, ctx });
      await done();
    };
    await run();
    vi.stubEnv("VERCEL", "1");
    await run();
    expect(api.sent.map((hit) => hit.body.ip)).toEqual([undefined, "20.171.207.130"]);
  });

  it("never throws, even when fetch does or the request is odd", async () => {
    const { trackCrawler, withCrawlerTracking } = await load();
    vi.stubGlobal("fetch", () => {
      throw new Error("boom");
    });
    const { ctx, done } = context();
    expect(() => trackCrawler(crawlerRequest(), { key: KEY, ctx })).not.toThrow();
    await expect(done()).resolves.toBeDefined();
    expect(() =>
      trackCrawler({} as Request, { key: KEY, ctx: { waitUntil: () => {} } }),
    ).not.toThrow();
    const handler = withCrawlerTracking(
      () => new Response("ok"),
      () => {
        throw new Error("bad options");
      },
    );
    await expect(handler(crawlerRequest(), {}, ctx)).resolves.toBeInstanceOf(Response);
  });
});

describe("withCrawlerTracking", () => {
  it("sends the response status after the handler, through ctx.waitUntil, with options from env", async () => {
    const { withCrawlerTracking } = await load();
    const api = mockApi();
    const { ctx, done } = context();
    const fetchHandler = withCrawlerTracking(
      () => new Response("gone", { status: 410 }),
      (env: { KEY: string }) => ({ key: env.KEY }),
    );
    const response = await fetchHandler(crawlerRequest(), { KEY }, ctx);
    expect(response.status).toBe(410);
    await done();
    expect(api.sent[0]?.body).toMatchObject({ key: KEY, status: 410 });
  });
});

describe("limits", () => {
  it("cuts the user agent to the API's limit", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const { ctx, done } = context();
    trackCrawler(crawlerRequest(undefined, { "user-agent": `GPTBot/1.2 ${"x".repeat(3000)}` }), {
      key: KEY,
      ctx,
    });
    await done();
    expect(api.sent[0]?.body.userAgent).toHaveLength(1024);
    expect(specErrors(api.sent[0]?.body)).toEqual([]);
  });

  it("skips a hit whose URL is too long, rather than storing a cut-off page", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    trackCrawler(crawlerRequest(`https://example.com/${"a".repeat(2100)}`), { key: KEY });
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("leaves out targetUri when too long, and the signature when a field is", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const signed = {
      "signature-agent": '"https://chatgpt.com"',
      "signature-input": "sig1=();created=1",
      signature: "sig1=:abc=:",
    };
    const { ctx, done } = context();
    trackCrawler(crawlerRequest(`https://example.com/a?q=${"x".repeat(8200)}`, signed), {
      key: KEY,
      ctx,
    });
    trackCrawler(crawlerRequest(undefined, { ...signed, signature: "s".repeat(2049) }), {
      key: KEY,
      ctx,
    });
    trackCrawler(crawlerRequest(undefined, { "signature-agent": '"https://chatgpt.com"' }), {
      key: KEY,
      ctx,
    });
    await done();
    expect(api.sent.map((hit) => hit.body.signature)).toEqual([
      { agent: '"https://chatgpt.com"', input: "sig1=();created=1", signature: "sig1=:abc=:" },
      undefined,
      undefined,
    ]);
    for (const hit of api.sent) expect(specErrors(hit.body)).toEqual([]);
  });

  it("drops the signature when the body would pass 16 KB", async () => {
    const { trackCrawler } = await load();
    const api = mockApi();
    const { ctx, done } = context();
    // Each field is within its own limit, but escaped quotes and two-byte characters add up.
    trackCrawler(
      crawlerRequest(`https://example.com/${"p".repeat(2000)}?q=${"x".repeat(6000)}`, {
        "user-agent": `GPTBot/1.2 ${"\u00ff".repeat(1013)}`,
        "signature-agent": `"https://${"a".repeat(480)}.example"`,
        "signature-input": '"'.repeat(2048),
        signature: "s".repeat(2048),
      }),
      { key: KEY, ctx },
    );
    await done();
    const body = api.sent[0]?.body;
    expect(body?.signature).toBeUndefined();
    expect(new TextEncoder().encode(JSON.stringify(body)).length).toBeLessThanOrEqual(16384);
  });
});

describe("cleanIp", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    [" 203.0.113.7 ", "203.0.113.7"],
    ["203.0.113.7:443", "203.0.113.7"],
    ["2001:db8::1", "2001:db8::1"],
    ["[2001:db8::1]", "2001:db8::1"],
    ["[2001:db8::1]:8080", "2001:db8::1"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["::FFFF:203.0.113.7", "203.0.113.7"],
    ["fe80::1%eth0", undefined],
    ["203.0.113.7, 10.0.0.1", undefined],
    ["01.2.3.4", undefined],
    ["unknown", undefined],
    ["", undefined],
    [null, undefined],
  ])("turns %j into %j", (value, expected) => {
    expect(cleanIp(value)).toBe(expected);
    if (expected)
      expect(
        specErrors({
          key: KEY,
          url: "https://a.test/",
          method: "GET",
          userAgent: "",
          ip: expected,
        }),
      ).toEqual([]);
  });
});

describe("answers from the API", () => {
  async function scenario(answer: () => Response) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
    const { trackCrawler } = await load();
    const api = mockApi(answer);
    const send = async (url = "https://example.com/") => {
      const { ctx, done } = context();
      trackCrawler(crawlerRequest(url), { key: KEY, ctx });
      await done();
    };
    const sends = () => api.fetch.mock.calls.length;
    const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
    return { send, sends, advance };
  }

  const HOUR = 3_600_000;

  it("429 stops until error.retryAfter", async () => {
    const { send, sends, advance } = await scenario(
      refusal(
        429,
        { code: "quota_exceeded", message: "Allowance used.", retryAfter: 7200 },
        { "retry-after": "60" },
      ),
    );
    await send();
    await send();
    expect(sends()).toBe(1);
    advance(7199_000);
    await send();
    expect(sends()).toBe(1);
    advance(2000);
    await send();
    expect(sends()).toBe(2);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("429 without a body falls back to Retry-After, then to an hour", async () => {
    const header = await scenario(
      () => new Response("slow down", { status: 429, headers: { "retry-after": "120" } }),
    );
    await header.send();
    header.advance(121_000);
    await header.send();
    expect(header.sends()).toBe(2);

    const none = await scenario(() => new Response("slow down", { status: 429 }));
    await none.send();
    none.advance(HOUR - 1000);
    await none.send();
    expect(none.sends()).toBe(1);
    none.advance(2000);
    await none.send();
    expect(none.sends()).toBe(2);
  });

  it("plan_required stops for 24 hours", async () => {
    const { send, sends, advance } = await scenario(
      refusal(403, { code: "plan_required", message: "Upgrade." }),
    );
    await send();
    advance(23 * HOUR);
    await send();
    expect(sends()).toBe(1);
    advance(HOUR + 1000);
    await send();
    expect(sends()).toBe(2);
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [400, "invalid_payload"],
    [413, "payload_too_large"],
  ])("%i %s stops for an hour and is logged once", async (status, code) => {
    const { send, sends, advance } = await scenario(refusal(status, { code, message: "No." }));
    await send();
    await send();
    advance(HOUR - 1000);
    await send();
    expect(sends()).toBe(1);
    advance(2000);
    await send();
    expect(sends()).toBe(2);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.warn).mock.calls[0]?.[0]).toContain(code);
  });

  it("hostname_not_registered stops only that hostname, for an hour", async () => {
    const { send, sends, advance } = await scenario(
      refusal(400, {
        code: "invalid_payload",
        message: "Add it in the website's settings.",
        details: [{ path: "url", issue: "hostname_not_registered" }],
      }),
    );
    await send("https://staging.example.net/");
    await send("https://staging.example.net/other");
    expect(sends()).toBe(1);
    await send("https://example.com/");
    expect(sends()).toBe(2);
    advance(HOUR + 1000);
    await send("https://staging.example.net/");
    expect(sends()).toBe(3);
  });

  it.each([500, 503, 302])("%i drops the hit and keeps sending", async (status) => {
    const { send, sends } = await scenario(() => new Response(null, { status }));
    await send();
    await send();
    expect(sends()).toBe(2);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe("every documented crawler-hits response", () => {
  const spec = JSON.parse(
    readFileSync(new URL("../../../openapi/v1.json", import.meta.url), "utf8"),
  ) as { paths: Record<string, { post: { responses: Record<string, DocumentedResponse> } }> };
  type DocumentedResponse = {
    headers?: Record<string, unknown>;
    content?: {
      "application/json"?: { example?: unknown; examples?: Record<string, { value: unknown }> };
    };
  };
  const responses = spec.paths["/api/v1/crawler-hits"]?.post.responses ?? {};
  const examples = Object.entries(responses).flatMap(([status, response]) => {
    const content = response.content?.["application/json"];
    return [
      ...(content?.example
        ? [{ status: Number(status), name: "example", body: content.example }]
        : []),
      ...Object.entries(content?.examples ?? {}).map(([name, example]) => ({
        status: Number(status),
        name,
        body: example.value,
      })),
    ];
  });

  it("documents every status the package handles", () => {
    expect([...new Set(examples.map((e) => e.status))].sort()).toEqual([
      202, 400, 401, 403, 413, 429, 500, 503,
    ]);
  });

  it.each(examples.map((e) => [e.status, e.name, e] as const))(
    "%i %s: keeps sending only when it should",
    async (status, _name, example) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { trackCrawler } = await load();
      const api = mockApi(() => Response.json(example.body, { status }));
      for (let i = 0; i < 2; i++) {
        const { ctx, done } = context();
        trackCrawler(crawlerRequest(), { key: KEY, ctx });
        await done();
      }
      const keepsSending = status === 202 || status >= 500;
      expect(api.fetch).toHaveBeenCalledTimes(keepsSending ? 2 : 1);
      expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(keepsSending ? 0 : 1);
    },
  );
});
