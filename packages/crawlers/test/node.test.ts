import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GPTBOT, KEY, load, mockApi, specErrors } from "./helpers.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** Serves one request through `handler`, with the real Node.js request and response. */
async function serve(handler: Handler, path: string, headers: Record<string, string>) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    // node:http, not fetch: fetch is the mocked Graytower API in these tests.
    const { request } = await import("node:http");
    return await new Promise<number>((resolve, reject) => {
      request({ port, path, headers }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      })
        .on("error", reject)
        .end();
    });
  } finally {
    server.close();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("crawlerMiddleware", () => {
  it("sends the hit after the response, with its status, host and socket IP", async () => {
    const { crawlerMiddleware } = await load();
    const api = mockApi();
    const middleware = crawlerMiddleware({ key: KEY });
    const status = await serve(
      (req, res) =>
        middleware(req, res, () => {
          res.statusCode = 404;
          res.end("not found");
        }),
      "/missing?ref=x",
      { "user-agent": GPTBOT, host: "example.com" },
    );
    expect(status).toBe(404);
    await vi.waitFor(() => expect(api.sent).toHaveLength(1));
    const body = api.sent[0]?.body;
    expect(body).toMatchObject({
      url: "http://example.com/missing",
      status: 404,
      ip: "127.0.0.1",
    });
    expect(specErrors(body)).toEqual([]);
  });

  it("adds nothing to people's requests", async () => {
    const { crawlerMiddleware } = await load();
    const api = mockApi();
    const middleware = crawlerMiddleware({ key: KEY });
    let added = -1;
    await serve(
      (req, res) => {
        // Node.js itself may listen for "finish"; the middleware must add nothing.
        const before = res.listenerCount("finish");
        middleware(req, res, () => {
          added = res.listenerCount("finish") - before;
          res.end("hi");
        });
      },
      "/",
      { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36" },
    );
    expect(added).toBe(0);
    expect(api.fetch).not.toHaveBeenCalled();
  });
});

describe("trackNodeCrawler", () => {
  it("sends at once when the response is already finished (Fastify onResponse)", async () => {
    const { trackNodeCrawler } = await load();
    const api = mockApi();
    await serve(
      (req, res) => {
        res.statusCode = 200;
        res.end("ok", () =>
          trackNodeCrawler(req, res, {
            key: KEY,
            clientIp: "::ffff:20.171.207.130",
            publicOrigin: "https://example.com",
          }),
        );
      },
      "/docs",
      { "user-agent": GPTBOT, host: "internal:3000", "x-forwarded-proto": "https" },
    );
    await vi.waitFor(() => expect(api.sent).toHaveLength(1));
    expect(api.sent[0]?.body).toMatchObject({
      url: "https://example.com/docs",
      status: 200,
      ip: "20.171.207.130",
    });
  });

  it("reads Express's originalUrl and req.ip, and x-forwarded-proto", async () => {
    const { trackNodeCrawler } = await load();
    const api = mockApi();
    const finish: (() => void)[] = [];
    trackNodeCrawler(
      {
        method: "GET",
        url: "/post",
        originalUrl: "/blog/post",
        ip: "2001:db8::7",
        headers: { "user-agent": GPTBOT, host: "example.com", "x-forwarded-proto": "https, http" },
      },
      { statusCode: 301, once: (_event, listener) => finish.push(listener) },
      { key: KEY },
    );
    expect(api.fetch).not.toHaveBeenCalled();
    for (const listener of finish) listener();
    await vi.waitFor(() => expect(api.sent).toHaveLength(1));
    expect(api.sent[0]?.body).toMatchObject({
      url: "https://example.com/blog/post",
      status: 301,
      ip: "2001:db8::7",
    });
  });

  it("skips a request with no Host header and never throws", async () => {
    const { trackNodeCrawler } = await load();
    const api = mockApi();
    const res = { statusCode: 200, writableFinished: true, once: () => undefined };
    trackNodeCrawler({ headers: { "user-agent": GPTBOT } }, res, { key: KEY });
    expect(() =>
      trackNodeCrawler(null as unknown as IncomingMessage, res, { key: KEY }),
    ).not.toThrow();
    expect(api.fetch).not.toHaveBeenCalled();
  });
});

describe("paths that look like another host", () => {
  it("stay paths, with publicOrigin and in Node.js", async () => {
    const { trackCrawler, trackNodeCrawler } = await load();
    const api = mockApi();
    const pending: Promise<unknown>[] = [];
    trackCrawler(
      new Request("http://internal:3000//evil.example/x?y=1", {
        headers: { "user-agent": GPTBOT },
      }),
      {
        key: KEY,
        publicOrigin: "https://example.com",
        ctx: { waitUntil: (promise) => void pending.push(promise) },
      },
    );
    await Promise.all(pending);
    trackNodeCrawler(
      {
        method: "GET",
        url: "//evil.example/x?y=1",
        headers: { host: "example.com", "user-agent": GPTBOT },
      },
      { statusCode: 200, writableFinished: true, once: () => undefined },
      { key: KEY },
    );
    await vi.waitFor(() => expect(api.sent).toHaveLength(2));
    expect(api.sent.map((hit) => hit.body.url)).toEqual([
      "https://example.com//evil.example/x",
      "http://example.com//evil.example/x",
    ]);
  });
});
