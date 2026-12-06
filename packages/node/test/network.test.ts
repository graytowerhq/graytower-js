import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Graytower, NetworkError } from "../src/index.js";
import { ANON, KEY, silentLogger } from "./helpers.js";

/** Real HTTP over the loopback interface, with real timers, for failures a mock fetch can't fake. */

interface Body {
  eventId?: string;
  operations?: { eventId: string }[];
}

type Route = (req: IncomingMessage, res: ServerResponse, attempt: number, body: Body) => void;

const servers: Server[] = [];

async function serve(route: Route): Promise<{ url: string; requests: IncomingMessage[] }> {
  const requests: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    requests.push(req);
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => route(req, res, requests.length, raw ? JSON.parse(raw) : undefined));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** Answers like the API: every event accepted. */
const accept: Route = (_req, res, _attempt, body) => {
  res.writeHead(202, { "content-type": "application/json", "request-id": "req_real" });
  const data = body.operations
    ? {
        results: body.operations.map((op: { eventId: string }) => ({
          eventId: op.eventId,
          status: "accepted",
        })),
      }
    : { eventId: body.eventId, status: "accepted" };
  res.end(JSON.stringify({ data }));
};

function client(baseUrl: string, options: ConstructorParameters<typeof Graytower>[0] = {}) {
  return new Graytower({
    apiKey: KEY,
    baseUrl,
    logger: silentLogger(),
    onError: () => {},
    flushMode: "batched",
    ...options,
  });
}

describe("network failures", () => {
  it("retries after the connection is reset, with the same eventId", async () => {
    const bodies: Body[] = [];
    const { url } = await serve((req, res, attempt, body) => {
      bodies.push(body);
      if (attempt < 3) {
        req.socket.destroy();
        return;
      }
      accept(req, res, attempt, body);
    });
    const result = await client(url).send("a", { anonymousId: ANON });
    expect(result.status).toBe("accepted");
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies.map((b) => b.eventId)).size).toBe(1);
  });

  it("delivers once the server answers after resets", async () => {
    let eventId = "";
    const { url, requests } = await serve((req, res, attempt) => {
      if (attempt === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(202, { "content-type": "application/json", "request-id": "req_ok" });
      res.end(JSON.stringify({ data: { eventId, status: "duplicate" } }));
    });
    const graytower = client(url);
    const { createEventId } = await import("../src/index.js");
    eventId = createEventId();
    const result = await graytower.send("a", { anonymousId: ANON, eventId });
    expect(result).toEqual({ status: "duplicate", eventId, requestId: "req_ok" });
    expect(requests).toHaveLength(2);
  });

  it("treats a truncated body as an unknown outcome and retries", async () => {
    const { url, requests } = await serve((_req, res) => {
      res.writeHead(202, { "content-type": "application/json", "content-length": "500" });
      res.write('{"data":{"eventId":');
      res.socket?.destroy();
    });
    const error = await client(url, { retry: { maxDirectAttempts: 2 } })
      .send("a", { anonymousId: ANON })
      .catch((e) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(requests).toHaveLength(2);
  });

  it("times out a server that never answers", async () => {
    const { url } = await serve(() => {});
    const started = Date.now();
    const error = await client(url, { timeoutMs: 200, retry: { maxDirectAttempts: 1 } })
      .send("a", { anonymousId: ANON })
      .catch((e) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.code).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("refuses redirects, so the key never reaches another host", async () => {
    const target = await serve(accept);
    const { url, requests } = await serve((_req, res) => {
      res.writeHead(307, { location: `${target.url}/api/v1/events` });
      res.end();
    });
    const error = await client(url, { retry: { maxDirectAttempts: 1 } })
      .send("a", { anonymousId: ANON })
      .catch((e) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(requests).toHaveLength(1);
    expect(target.requests).toHaveLength(0);
  });

  it("sends the headers the API expects", async () => {
    const { url, requests } = await serve(accept);
    await client(url)
      .send("a", { anonymousId: ANON })
      .catch(() => {});
    const headers = requests[0]?.headers;
    expect(headers?.authorization).toBe(`Bearer ${KEY}`);
    expect(headers?.["content-type"]).toBe("application/json");
    expect(headers?.["user-agent"]).toMatch(/^graytower-node\/\S+ \(node\/\S+; api\/v1\)$/);
  });

  it("queued events survive a server that comes back", async () => {
    let up = false;
    const { url, requests } = await serve((req, res, attempt, body) => {
      if (up) return accept(req, res, attempt, body);
      res.writeHead(503, { "content-type": "application/json", "retry-after": "0" });
      res.end(JSON.stringify({ error: { code: "unavailable", message: "down", requestId: "r" } }));
    });
    const graytower = client(url, { random: () => 0 });
    graytower.track("a", { anonymousId: ANON });
    await graytower.flush({ timeoutMs: 50 });
    expect(graytower.stats().queued).toBe(1);
    up = true;
    await graytower.flush({ timeoutMs: 1000 });
    expect(graytower.stats()).toMatchObject({ queued: 0, deliveredEvents: 1, droppedEvents: 0 });
    expect(requests.length).toBeGreaterThan(1);
    await graytower.shutdown();
  });
});
