import type { AddressInfo } from "node:net";
import express from "express";
import Fastify from "fastify";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { graytowerProxy as expressProxy } from "../src/express.js";
import { graytowerProxyPlugin } from "../src/fastify.js";
import { graytowerProxy as honoProxy } from "../src/hono.js";
import { silentLogger } from "./helpers.js";

const SECRET = `gtp_${"a".repeat(43)}`;
const BODY = '{"writeKey":"k","type":"pageview"}';

interface Forwarded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** Proxy options with a recording upstream. */
function upstream() {
  const forwarded: Forwarded[] = [];
  const logger = silentLogger();
  return {
    forwarded,
    logger,
    options: {
      secret: SECRET,
      logger,
      fetch: async (url: string, init: { method?: string; headers?: unknown; body?: unknown }) => {
        forwarded.push({
          url,
          method: init.method ?? "GET",
          headers: Object.fromEntries(new Headers(init.headers as HeadersInit).entries()),
          body: init.body ? new TextDecoder().decode(init.body as ArrayBuffer) : undefined,
        });
        const script = url.endsWith(".js");
        return new Response(script ? "/* tracker */" : null, {
          status: script ? 200 : 204,
          headers: {
            "content-type": script ? "text/javascript" : "text/plain",
            "cache-control": "public, max-age=60",
            "set-cookie": "a=b",
          },
        });
      },
    },
  };
}

const collectInit = (headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "text/plain",
    cookie: "session=secret",
    "x-graytower-client-ip": "198.51.100.66",
    "user-agent": "Mozilla/5.0 Test",
    ...headers,
  },
  body: BODY,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("graytowerProxy() for Express", () => {
  async function serve(app: express.Express, run: (base: string) => Promise<void>) {
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      server.close();
    }
  }

  it("serves the tracker and forwards collect with the socket address", async () => {
    const { options, forwarded } = upstream();
    const app = express();
    app.use(expressProxy({ ...options, prefix: "/_e" }));
    app.get("/", (_req, res) => {
      res.send("app");
    });
    await serve(app, async (base) => {
      const script = await fetch(`${base}/_e/js/script.js`);
      expect(script.status).toBe(200);
      expect(await script.text()).toBe("/* tracker */");
      expect(script.headers.get("cache-control")).toBe("public, max-age=60");
      expect(script.headers.get("set-cookie")).toBeNull();

      const collect = await fetch(`${base}/_e/api/collect`, collectInit());
      expect(collect.status).toBe(204);
      expect(collect.headers.get("cache-control")).toBe("no-store");
      expect(forwarded[1]).toMatchObject({
        url: "https://graytower.app/api/collect",
        body: BODY,
        headers: {
          "x-graytower-proxy-secret": SECRET,
          "x-graytower-client-ip": "127.0.0.1",
          "user-agent": "Mozilla/5.0 Test",
        },
      });
      expect(forwarded[1]?.headers).not.toHaveProperty("cookie");

      expect(await (await fetch(`${base}/`)).text()).toBe("app");
      expect((await fetch(`${base}/_e/other`)).status).toBe(404);
      expect(forwarded).toHaveLength(2);
    });
  });

  it("uses req.ip, so trust proxy decides which address counts", async () => {
    const { options, forwarded } = upstream();
    const app = express();
    app.set("trust proxy", "loopback");
    app.use(expressProxy({ ...options, prefix: "/_e" }));
    await serve(app, async (base) => {
      await fetch(`${base}/_e/api/collect`, collectInit({ "x-forwarded-for": "203.0.113.9" }));
      expect(forwarded[0]?.headers["x-graytower-client-ip"]).toBe("203.0.113.9");
    });
  });

  it("forwards the body even when a parser ran first, and warns for express.json()", async () => {
    for (const parser of [express.text({ type: "*/*" }), express.raw({ type: "*/*" })]) {
      const { options, forwarded, logger } = upstream();
      const app = express();
      app.use(parser);
      app.use(expressProxy({ ...options, prefix: "/_e" }));
      await serve(app, async (base) => {
        await fetch(`${base}/_e/api/collect`, collectInit());
        expect(forwarded[0]?.body).toBe(BODY);
        expect(logger.lines).toHaveLength(0);
      });
    }
    const { options, forwarded, logger } = upstream();
    const app = express();
    app.use(express.json());
    app.use(expressProxy({ ...options, prefix: "/_e" }));
    await serve(app, async (base) => {
      await fetch(
        `${base}/_e/api/stripe/attribution`,
        collectInit({ "content-type": "application/json" }),
      );
      expect(JSON.parse(forwarded[0]?.body ?? "")).toEqual(JSON.parse(BODY));
      expect(logger.lines[0]?.message).toContain("before your body parsers");
    });
  });

  it("refuses a body over 256 KB", async () => {
    const { options, forwarded } = upstream();
    const app = express();
    app.use(expressProxy({ ...options, prefix: "/_e" }));
    await serve(app, async (base) => {
      const response = await fetch(`${base}/_e/api/collect`, {
        method: "POST",
        body: "x".repeat(256 * 1024 + 10),
      });
      expect(response.status).toBe(413);
      expect(forwarded).toHaveLength(0);
    });
  });

  it("takes a clientIp option", async () => {
    const { options, forwarded } = upstream();
    const app = express();
    app.use(
      expressProxy({ ...options, clientIp: (req) => req.headers["x-lb-ip"] as string | undefined }),
    );
    await serve(app, async (base) => {
      await fetch(`${base}/x/api/collect`, collectInit({ "x-lb-ip": "203.0.113.5" }));
      expect(forwarded[0]?.headers["x-graytower-client-ip"]).toBe("203.0.113.5");
    });
  });
});

describe("graytowerProxy() for Hono", () => {
  it("serves the tracker, and leaves other routes to the app", async () => {
    const { options, forwarded } = upstream();
    const app = new Hono().use(honoProxy({ ...options, prefix: "/_e" }));
    app.get("/", (c) => c.text("app"));
    const script = await app.request("/_e/js/script.js");
    expect(await script.text()).toBe("/* tracker */");
    expect(await (await app.request("/")).text()).toBe("app");
    expect((await app.request("/_e/other")).status).toBe(404);
    expect(forwarded).toHaveLength(1);
  });

  it("reads the connection's address on Node.js, Bun, and Deno", async () => {
    const envs = [
      { incoming: { socket: { remoteAddress: "203.0.113.1" } } }, // @hono/node-server
      { requestIP: () => ({ address: "203.0.113.2" }) }, // Bun's server
      { remoteAddr: { hostname: "203.0.113.3" } }, // Deno.serve's info
    ];
    const { options, forwarded } = upstream();
    const app = new Hono().use(honoProxy({ ...options, prefix: "/_e" }));
    for (const env of envs) {
      await app.request("/_e/api/collect", collectInit(), env);
    }
    expect(forwarded.map((f) => f.headers["x-graytower-client-ip"])).toEqual([
      "203.0.113.1",
      "203.0.113.2",
      "203.0.113.3",
    ]);
    expect(forwarded[0]?.body).toBe(BODY);
    expect(forwarded[0]?.headers).not.toHaveProperty("cookie");
  });

  it("on Workers, uses Cloudflare's CF-Connecting-IP", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const { options, forwarded } = upstream();
    const app = new Hono().use(honoProxy({ ...options, prefix: "/_e" }));
    await app.request("/_e/api/collect", collectInit({ "cf-connecting-ip": "203.0.113.4" }), {});
    expect(forwarded[0]?.headers["x-graytower-client-ip"]).toBe("203.0.113.4");
  });

  it("trusts no header without a connection or platform, and takes clientIp", async () => {
    const { options, forwarded } = upstream();
    const plain = new Hono().use(honoProxy({ ...options, prefix: "/_e" }));
    await plain.request("/_e/api/collect", collectInit({ "x-real-ip": "203.0.113.6" }));
    expect(forwarded[0]?.headers).not.toHaveProperty("x-graytower-client-ip");

    const custom = new Hono().use(
      honoProxy({ ...options, prefix: "/_e", clientIp: (c) => c.req.header("x-lb-ip") }),
    );
    await custom.request("/_e/api/collect", collectInit({ "x-lb-ip": "203.0.113.7" }));
    expect(forwarded[1]?.headers["x-graytower-client-ip"]).toBe("203.0.113.7");
  });
});

describe("graytowerProxyPlugin() for Fastify", () => {
  it("serves the tracker and forwards collect with request.ip", async () => {
    const { options, forwarded } = upstream();
    const app = Fastify();
    await app.register(graytowerProxyPlugin({ ...options, prefix: "/_e" }));
    try {
      const script = await app.inject({ url: "/_e/js/script.js" });
      expect(script.statusCode).toBe(200);
      expect(script.body).toBe("/* tracker */");
      expect(script.headers["set-cookie"]).toBeUndefined();

      const collect = await app.inject({
        method: "POST",
        url: "/_e/api/collect",
        headers: collectInit().headers as Record<string, string>,
        payload: BODY,
        remoteAddress: "203.0.113.8",
      });
      expect(collect.statusCode).toBe(204);
      expect(collect.headers["cache-control"]).toBe("no-store");
      expect(forwarded[1]).toMatchObject({
        body: BODY,
        headers: { "x-graytower-proxy-secret": SECRET, "x-graytower-client-ip": "203.0.113.8" },
      });
      expect(forwarded[1]?.headers).not.toHaveProperty("cookie");
    } finally {
      await app.close();
    }
  });

  it("keeps the raw body, without touching the app's own parsers", async () => {
    const { options, forwarded } = upstream();
    const app = Fastify();
    await app.register(graytowerProxyPlugin({ ...options, prefix: "/_e" }));
    app.post("/app", async (request) => ({ parsed: request.body }));
    try {
      await app.inject({
        method: "POST",
        url: "/_e/api/stripe/attribution",
        headers: { "content-type": "application/json" },
        payload: BODY,
      });
      await app.inject({ method: "POST", url: "/_e/api/collect", payload: BODY });
      expect(forwarded.map((f) => f.body)).toEqual([BODY, BODY]);
      const own = await app.inject({
        method: "POST",
        url: "/app",
        headers: { "content-type": "application/json" },
        payload: '{"a":1}',
      });
      expect(own.json()).toEqual({ parsed: { a: 1 } });
    } finally {
      await app.close();
    }
  });

  it("answers 404 for other paths, 405 for a wrong method, and 413 over 256 KB", async () => {
    const { options, forwarded } = upstream();
    const app = Fastify();
    await app.register(graytowerProxyPlugin({ ...options, prefix: "_e/" }));
    try {
      expect((await app.inject({ url: "/_e/other" })).statusCode).toBe(404);
      expect((await app.inject({ url: "/_e/api/collect" })).statusCode).toBe(405);
      const big = await app.inject({
        method: "POST",
        url: "/_e/api/collect",
        headers: { "content-type": "text/plain" },
        payload: "x".repeat(256 * 1024 + 10),
      });
      expect(big.statusCode).toBe(413);
      expect(forwarded).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("uses trustProxy through request.ip, and takes clientIp", async () => {
    const { options, forwarded } = upstream();
    const trusting = Fastify({ trustProxy: true });
    await trusting.register(graytowerProxyPlugin({ ...options, prefix: "/_e" }));
    const custom = Fastify();
    await custom.register(
      graytowerProxyPlugin({
        ...options,
        prefix: "/_e",
        clientIp: (request) => request.headers["x-lb-ip"] as string,
      }),
    );
    try {
      await trusting.inject({
        method: "POST",
        url: "/_e/api/collect",
        headers: { "x-forwarded-for": "203.0.113.10" },
        payload: BODY,
      });
      await custom.inject({
        method: "POST",
        url: "/_e/api/collect",
        headers: { "x-lb-ip": "203.0.113.11" },
        payload: BODY,
      });
      expect(forwarded.map((f) => f.headers["x-graytower-client-ip"])).toEqual([
        "203.0.113.10",
        "203.0.113.11",
      ]);
    } finally {
      await trusting.close();
      await custom.close();
    }
  });
});
