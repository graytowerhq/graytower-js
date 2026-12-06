// A small stand-in for the Graytower API, for the runtime smoke tests. It answers like the
// real API, records what arrived, and fails the first batch with a 503 so every runtime also
// exercises a retry.
import { createServer } from "node:http";

export async function startMockApi() {
  const received = {
    events: [],
    attributions: [],
    userAgents: new Set(),
    authorization: new Set(),
  };
  let batches = 0;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const reply = (status, body, headers = {}) => {
        res.writeHead(status, {
          "content-type": "application/json",
          "request-id": "req_smoke",
          ...headers,
        });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET" && req.url === "/__received") {
        return reply(200, { events: received.events, attributions: received.attributions.length });
      }
      received.userAgents.add(req.headers["user-agent"]);
      received.authorization.add(req.headers.authorization);
      const body = raw ? JSON.parse(raw) : {};
      if (req.url === "/api/v1/events/batch") {
        if (++batches === 1) {
          return reply(
            503,
            { error: { code: "unavailable", message: "warming up", requestId: "req_503" } },
            { "retry-after": "0" },
          );
        }
        const results = body.operations.map((op) => {
          const duplicate = received.events.some((e) => e.eventId === op.eventId);
          if (!duplicate) received.events.push(op);
          return { eventId: op.eventId, status: duplicate ? "duplicate" : "accepted" };
        });
        return reply(202, { data: { results } });
      }
      if (req.url === "/api/v1/events") {
        const duplicate = received.events.some((e) => e.eventId === body.eventId);
        if (!duplicate) received.events.push(body);
        return reply(202, {
          data: { eventId: body.eventId, status: duplicate ? "duplicate" : "accepted" },
        });
      }
      if (req.url === "/api/v1/payments/attribution") {
        received.attributions.push(body);
        return reply(200, {
          data: {
            paymentIntentId: body.paymentIntentId ?? "pi_from_cs",
            updated: true,
            ingested: false,
          },
        });
      }
      if (req.url === "/redirect/api/v1/events") {
        res.writeHead(307, { location: "/api/v1/events" });
        return res.end();
      }
      reply(404, { error: { code: "not_found", message: "no route", requestId: "req_404" } });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, received, close: () => new Promise((resolve) => server.close(resolve)) };
}
