import type { AddressInfo } from "node:net";
import express from "express";
import Fastify from "fastify";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ClientLike, requestScope } from "../src/core/request.js";
import { graytowerMiddleware as expressMiddleware } from "../src/express.js";
import { graytowerPlugin } from "../src/fastify.js";
import { type GraytowerVariables, graytowerMiddleware as honoMiddleware } from "../src/hono.js";
import { VISITOR_COOKIE } from "../src/visitor.js";
import { setup } from "./helpers.js";

const ID = "3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70";
const OTHER = "9d8c7b6a-5f4e-4d3c-a2b1-0f9e8d7c6b5a";
const cookie = `theme=dark; ${VISITOR_COOKIE}=${ID}`;

/** A client that records what each method received. */
function fakeClient() {
  const calls: { method: string; args: unknown[] }[] = [];
  const record =
    (method: string, result?: unknown) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      return result;
    };
  const sent = { status: "accepted", eventId: "e", requestId: undefined };
  const client = {
    track: record("track"),
    send: record("send", Promise.resolve(sent)),
    identify: (...args: unknown[]) =>
      record(
        "identify",
        (args[1] as { send?: boolean })?.send ? Promise.resolve(sent) : undefined,
      )(...args),
    signup: (...args: unknown[]) =>
      record(
        "signup",
        (args[1] as { send?: boolean })?.send ? Promise.resolve(sent) : undefined,
      )(...args),
  } as unknown as ClientLike;
  return { client, calls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the request helper", () => {
  it("fills in the visitor ID from the request", async () => {
    const { client, calls } = fakeClient();
    const scope = requestScope(client, null, cookie);
    expect(scope.visitorId).toBe(ID);

    scope.track("plan_upgraded", { params: { plan: "pro" }, userId: "user_1" });
    await scope.send("plan_upgraded");
    scope.identify({ userId: "user_1", email: "a@example.com" });
    scope.signup({ userId: "user_1" });
    expect(calls).toEqual([
      {
        method: "track",
        args: ["plan_upgraded", { params: { plan: "pro" }, userId: "user_1", anonymousId: ID }],
      },
      { method: "send", args: ["plan_upgraded", { anonymousId: ID }] },
      {
        method: "identify",
        args: [{ userId: "user_1", email: "a@example.com", anonymousId: ID }, undefined],
      },
      { method: "signup", args: [{ userId: "user_1", anonymousId: ID }, undefined] },
    ]);
  });

  it("keeps an anonymousId you pass yourself", () => {
    const { client, calls } = fakeClient();
    requestScope(client, null, cookie).track("x", { anonymousId: OTHER });
    expect(calls[0]?.args[1]).toEqual({ anonymousId: OTHER });
  });

  it("sends userId alone when the request has no visitor", () => {
    const { client, calls } = fakeClient();
    const scope = requestScope(client, null, "theme=dark");
    expect(scope.visitorId).toBeUndefined();
    scope.track("x", { userId: "user_1" });
    expect(calls[0]?.args[1]).toEqual({ userId: "user_1", anonymousId: undefined });
  });

  it("returns the API's answer for identify and signup with { send: true }", async () => {
    const { client } = fakeClient();
    const scope = requestScope(client, null, cookie);
    expect(scope.identify({ userId: "u" })).toBeUndefined();
    await expect(scope.identify({ userId: "u" }, { send: true })).resolves.toMatchObject({
      status: "accepted",
    });
    await expect(scope.signup({ userId: "u" }, { send: true })).resolves.toMatchObject({
      status: "accepted",
    });
  });

  it("builds cross-domain links for the visitor", () => {
    const { client } = fakeClient();
    expect(requestScope(client, null, cookie).crossDomainUrl("https://example.net/pay")).toBe(
      `https://example.net/pay?_gt_vid=${ID}`,
    );
    expect(requestScope(client, null, "").crossDomainUrl("https://example.net/pay")).toBe(
      "https://example.net/pay",
    );
  });

  it("creates the client from a factory once, and only when it's used", () => {
    const { client, calls } = fakeClient();
    const factory = vi.fn((_context: string) => client);
    const unused = requestScope(factory, "ctx", cookie);
    expect(unused.visitorId).toBe(ID);
    expect(factory).not.toHaveBeenCalled();

    const used = requestScope(factory, "ctx", cookie);
    used.track("a");
    used.track("b");
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith("ctx");
    expect(calls).toHaveLength(2);
  });

  it("never throws from queued calls when the factory throws; send() rejects", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const scope = requestScope(
      () => {
        throw new Error("no key");
      },
      null,
      cookie,
    );
    expect(() => scope.track("x")).not.toThrow();
    expect(() => scope.identify({ userId: "u" })).not.toThrow();
    expect(error).toHaveBeenCalledTimes(2);
    await expect(scope.send("x")).rejects.toThrow("no key");
    await expect(scope.signup({ userId: "u" }, { send: true })).rejects.toThrow("no key");
  });

  it("delivers through a real client with the visitor's ID", async () => {
    const { client, api } = setup();
    requestScope(client, null, cookie).track("plan_upgraded", { params: { plan: "pro" } });
    await client.flush();
    const body = api.requests[0]?.body as { operations: Record<string, unknown>[] } | undefined;
    const operation = body?.operations[0];
    expect(operation).toMatchObject({ anonymousId: ID, type: "plan_upgraded" });
  });
});

describe("@graytower/node/express", () => {
  it("adds req.graytower and calls next()", async () => {
    const { client, calls } = fakeClient();
    const app = express();
    app.use(expressMiddleware(client));
    app.post("/signup", (req, res) => {
      req.graytower.signup({ userId: "user_1" });
      res.json({ visitorId: req.graytower.visitorId });
    });
    const server = app.listen(0);
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/signup`, {
        method: "POST",
        headers: { cookie },
      });
      expect(await response.json()).toEqual({ visitorId: ID });
      expect(calls[0]).toEqual({
        method: "signup",
        args: [{ userId: "user_1", anonymousId: ID }, undefined],
      });
    } finally {
      server.close();
    }
  });

  it("calls next() even when the request can't be read", () => {
    const next = vi.fn();
    const throwing = {
      get headers(): never {
        throw new Error("boom");
      },
    };
    expressMiddleware(fakeClient().client)(throwing as never, {}, next);
    expect(next).toHaveBeenCalledWith();
  });
});

describe("@graytower/node/hono", () => {
  it("sets c.get('graytower') and c.var.graytower", async () => {
    const { client, calls } = fakeClient();
    const app = new Hono().use(honoMiddleware(client));
    app.post("/signup", (c) => {
      c.get("graytower").track("signed_up");
      return c.json({ visitorId: c.var.graytower.visitorId });
    });
    const response = await app.request("/signup", { method: "POST", headers: { cookie } });
    expect(await response.json()).toEqual({ visitorId: ID });
    expect(calls[0]?.args).toEqual(["signed_up", { anonymousId: ID }]);
  });

  it("creates a client per request from the context, as on Workers", async () => {
    const { client } = fakeClient();
    const seen: unknown[] = [];
    const app = new Hono<{ Bindings: { KEY: string }; Variables: GraytowerVariables }>();
    app.use(
      honoMiddleware((c) => {
        seen.push(c.env.KEY);
        return client;
      }),
    );
    app.get("/", (c) => {
      c.get("graytower").track("x");
      return c.text("ok");
    });
    await app.request("/", { headers: { cookie } }, { KEY: "gts_key" });
    expect(seen).toEqual(["gts_key"]);
  });
});

describe("@graytower/node/fastify", () => {
  it("adds request.graytower to routes in encapsulated child plugins", async () => {
    const { client, calls } = fakeClient();
    const app = Fastify();
    await app.register(graytowerPlugin(client));
    await app.register(async (child) => {
      child.post("/signup", async (request) => {
        request.graytower.identify({ userId: "user_1" });
        return { visitorId: request.graytower.visitorId };
      });
    });
    try {
      const response = await app.inject({ method: "POST", url: "/signup", headers: { cookie } });
      expect(response.json()).toEqual({ visitorId: ID });
      expect(calls[0]).toEqual({
        method: "identify",
        args: [{ userId: "user_1", anonymousId: ID }, undefined],
      });
    } finally {
      await app.close();
    }
  });

  it("gives each request its own helper", async () => {
    const app = Fastify();
    await app.register(graytowerPlugin(fakeClient().client));
    app.get("/", async (request) => ({ visitorId: request.graytower.visitorId ?? null }));
    try {
      const withCookie = await app.inject({ url: "/", headers: { cookie } });
      const without = await app.inject({ url: "/" });
      expect(withCookie.json()).toEqual({ visitorId: ID });
      expect(without.json()).toEqual({ visitorId: null });
    } finally {
      await app.close();
    }
  });
});
