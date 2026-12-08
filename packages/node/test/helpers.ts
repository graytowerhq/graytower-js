import { vi } from "vitest";
import {
  Graytower,
  type GraytowerError,
  type GraytowerOptions,
  type Logger,
} from "../src/index.js";

export const KEY = "gts_test_events_key";
export const PAYMENTS_KEY = "gts_test_payments_key";
export const BASE_URL = "https://api.graytower.test";
export const ANON = "123e4567-e89b-42d3-a456-426614174000";
export const VISITOR = "123e4567-e89b-42d3-a456-426614174000";

export interface RecordedRequest {
  url: string;
  path: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  rawBody: string;
  redirect: RequestRedirect | undefined;
  signal: AbortSignal | undefined;
}

export type Handler = (request: RecordedRequest) => Response | Promise<Response>;

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "request-id": "req_test", ...headers },
  });
}

export function apiError(
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  return json(
    status,
    { error: { code, message: `${code} message`, requestId: "req_err", ...extra } },
    headers,
  );
}

/** The API's success answers: every event and identify call accepted, every attribution recorded. */
export const acceptAll: Handler = (request) => {
  if (request.path.endsWith("/api/v1/events/batch")) {
    const ops = (request.body as { operations: { eventId: string }[] }).operations;
    return json(202, {
      data: { results: ops.map((op) => ({ eventId: op.eventId, status: "accepted" })) },
    });
  }
  if (request.path.endsWith("/api/v1/events")) {
    const op = request.body as { eventId: string };
    return json(202, { data: { eventId: op.eventId, status: "accepted" } });
  }
  if (request.path.endsWith("/api/v1/identify")) {
    const op = request.body as { eventId: string };
    return json(202, { data: { eventId: op.eventId, status: "accepted" } });
  }
  if (request.path.endsWith("/api/v1/payments/attribution")) {
    return json(200, { data: { paymentIntentId: "pi_123", updated: true, ingested: false } });
  }
  return json(404, {});
};

/** A fake API behind an injected `fetch`. Swap `handler` to change its behaviour mid-test. */
export class MockApi {
  requests: RecordedRequest[] = [];
  handler: Handler = acceptAll;

  fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const rawBody = typeof init.body === "string" ? init.body : "";
    const url = new URL(input);
    const request: RecordedRequest = {
      url: input,
      path: url.pathname,
      method: init.method ?? "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: rawBody ? JSON.parse(rawBody) : undefined,
      rawBody,
      redirect: init.redirect,
      signal: init.signal ?? undefined,
    };
    this.requests.push(request);
    return this.handler(request);
  };

  /** Event IDs from every batch request, in order. */
  batchedIds(): string[] {
    return this.requests
      .filter((r) => r.path === "/api/v1/events/batch")
      .flatMap((r) =>
        (r.body as { operations: { eventId: string }[] }).operations.map((o) => o.eventId),
      );
  }
}

/** A `fetch` that never answers until its signal aborts. */
export function hangingFetch(_input: string, init: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
}

export function silentLogger(): Logger & {
  lines: { level: string; message: string }[];
} {
  const lines: { level: string; message: string }[] = [];
  return {
    lines,
    debug: (message) => lines.push({ level: "debug", message }),
    warn: (message) => lines.push({ level: "warn", message }),
    error: (message) => lines.push({ level: "error", message }),
  };
}

export function setup(options: GraytowerOptions = {}) {
  const api = new MockApi();
  const errors: GraytowerError[] = [];
  const logger = silentLogger();
  const client = new Graytower({
    apiKey: KEY,
    paymentsApiKey: PAYMENTS_KEY,
    baseUrl: BASE_URL,
    fetch: api.fetch,
    logger,
    onError: (error) => errors.push(error),
    flushMode: "batched",
    random: () => 1,
    ...options,
  });
  return { api, client, errors, logger };
}

/** Lets pending promise callbacks run without moving fake time. */
export async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}
