import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { vi } from "vitest";

const spec = JSON.parse(
  readFileSync(new URL("../../../openapi/v1.json", import.meta.url), "utf8"),
) as { components: { schemas: Record<string, unknown> } };

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ ...spec, $id: "openapi.json" });
const validate = ajv.getSchema("openapi.json#/components/schemas/CrawlerHitRequest");

/** Schema errors of a body against the spec's CrawlerHitRequest; empty when it's valid. */
export function specErrors(body: unknown): string[] {
  if (!validate) throw new Error("No CrawlerHitRequest schema in openapi/v1.json");
  return validate(body) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
}

export const KEY = "Xq3v9LmZ2pRt8YwKc4NfB7hJd1SgA6eU0oTiPzVyQ5E";
export const GPTBOT =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)";

export interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
  init: RequestInit;
}

/** Replaces fetch with a mock API that answers each request with `answer()`. */
export function mockApi(answer: () => Response = () => new Response(null, { status: 202 })) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    sent.push({
      url: String(input),
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)),
      init,
    });
    return answer();
  });
  vi.stubGlobal("fetch", fetch);
  return { sent, fetch };
}

export function refusal(status: number, error: Record<string, unknown>, headers = {}) {
  return () => Response.json({ error: { requestId: "req_1", ...error } }, { status, headers });
}

/** A fresh copy of the package, so each test starts with no stops and no warnings. */
export async function load() {
  vi.resetModules();
  return {
    ...(await import("../src/index.js")),
    ...(await import("../src/node.js")),
  };
}

export function crawlerRequest(
  url = "https://example.com/blog/post?utm_source=x#top",
  headers: Record<string, string> = {},
  method = "GET",
) {
  return new Request(url, { method, headers: { "user-agent": GPTBOT, ...headers } });
}

/** Lets the floating promises (fetch, its answer) settle. */
export async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
