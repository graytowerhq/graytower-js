import { afterEach, describe, expect, it, vi } from "vitest";
import { Graytower as EdgeGraytower } from "../src/edge.js";
import { NetworkError } from "../src/index.js";
import { ANON, BASE_URL, KEY, MockApi, setup, silentLogger } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the Edge entry point", () => {
  it("sends right away by default, with the runtime in the User-Agent", async () => {
    vi.stubGlobal("EdgeRuntime", "edge-runtime");
    const api = new MockApi();
    const graytower = new EdgeGraytower({
      apiKey: KEY,
      baseUrl: BASE_URL,
      fetch: api.fetch,
      logger: silentLogger(),
    });
    graytower.track("a", { anonymousId: ANON });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.headers["user-agent"]).toMatch(
      /\(edge-light\/edge-runtime; api\/v1\)$/,
    );
    expect(api.requests[0]?.redirect).toBe("error");
  });

  it('on Cloudflare Workers, uses redirect: manual (workerd refuses "error") and registers work with ctx.waitUntil', async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const api = new MockApi();
    const waited: Promise<unknown>[] = [];
    const graytower = new EdgeGraytower({
      apiKey: KEY,
      baseUrl: BASE_URL,
      fetch: api.fetch,
      logger: silentLogger(),
      ctx: { waitUntil: (p) => waited.push(p) },
    });
    graytower.track("a", { anonymousId: ANON });
    graytower.track("b", { anonymousId: ANON });
    await Promise.resolve();
    expect(waited).toHaveLength(1);
    await Promise.all(waited);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.redirect).toBe("manual");
    expect(api.requests[0]?.headers["user-agent"]).toMatch(/\(workerd\/unknown; api\/v1\)$/);
  });
});

describe("redirects", () => {
  it("are never followed, even when fetch hands one back", async () => {
    vi.useFakeTimers();
    const { client, api } = setup({ retry: { maxDirectAttempts: 1 } });
    api.handler = () =>
      new Response(null, { status: 307, headers: { location: "https://evil.example/" } });
    const error = await client.send("a", { anonymousId: ANON }).catch((e) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.message).toContain("redirect");
    expect(api.requests).toHaveLength(1);
  });
});
