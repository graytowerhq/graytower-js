import { describe, expect, it } from "vitest";
import { getVisitorId, VISITOR_COOKIE } from "../src/visitor.js";

const ID = "3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70";
const OTHER = "9d8c7b6a-5f4e-4d3c-a2b1-0f9e8d7c6b5a";
const header = `theme=dark; ${VISITOR_COOKIE}=${ID}; session=abc`;

/** The Next.js cookies() store shape: get(name) returns { name, value } or undefined. */
function cookieStore(cookies: Record<string, string>) {
  return {
    get: (name: string) => (name in cookies ? { name, value: cookies[name] as string } : undefined),
    has: (name: string) => name in cookies,
  };
}

describe("getVisitorId", () => {
  it("reads a raw Cookie header", () => {
    expect(getVisitorId(header)).toBe(ID);
    expect(getVisitorId(`${VISITOR_COOKIE}=${ID}`)).toBe(ID);
  });

  it("reads a Web Request and a Headers object", () => {
    const request = new Request("https://example.com/checkout", { headers: { cookie: header } });
    expect(getVisitorId(request)).toBe(ID);
    expect(getVisitorId(request.headers)).toBe(ID);
  });

  it("reads the Next.js cookies() store and a NextRequest", () => {
    expect(getVisitorId(cookieStore({ [VISITOR_COOKIE]: ID }))).toBe(ID);
    const nextRequest = Object.assign(new Request("https://example.com"), {
      cookies: cookieStore({ [VISITOR_COOKIE]: ID }),
    });
    expect(getVisitorId(nextRequest)).toBe(ID);
  });

  it("reads a SvelteKit cookie store, whose get() returns the string", () => {
    expect(
      getVisitorId({ get: (name: string) => (name === VISITOR_COOKIE ? ID : undefined) }),
    ).toBe(ID);
  });

  it("reads an Express req, with and without cookie-parser", () => {
    expect(getVisitorId({ headers: { cookie: header } })).toBe(ID);
    expect(getVisitorId({ headers: {}, cookies: { [VISITOR_COOKIE]: ID } })).toBe(ID);
  });

  it("falls back to the Cookie header when parsed cookies don't have it", () => {
    expect(getVisitorId({ headers: { cookie: header }, cookies: {} })).toBe(ID);
    expect(getVisitorId({ headers: { cookie: header }, cookies: cookieStore({}) })).toBe(ID);
  });

  it("reads a Fastify request, including a cookie header given as an array", () => {
    expect(getVisitorId({ headers: { cookie: ["a=1", `${VISITOR_COOKIE}=${ID}`] } })).toBe(ID);
  });

  it("reads a Hono context", () => {
    const raw = new Request("https://example.com", { headers: { cookie: header } });
    expect(
      getVisitorId({ req: { raw, header: (name: string) => raw.headers.get(name) ?? undefined } }),
    ).toBe(ID);
    expect(
      getVisitorId({ req: { header: (name: string) => (name === "cookie" ? header : undefined) } }),
    ).toBe(ID);
  });

  it("decodes a URL-encoded value and accepts upper-case hex", () => {
    expect(getVisitorId(`${VISITOR_COOKIE}=${encodeURIComponent(ID)}`)).toBe(ID);
    expect(getVisitorId(`${VISITOR_COOKIE}=${ID.toUpperCase()}`)).toBe(ID.toUpperCase());
  });

  it("returns the first valid value when the cookie appears more than once", () => {
    expect(
      getVisitorId(
        `${VISITOR_COOKIE}=not-an-id; ${VISITOR_COOKIE}=${ID}; ${VISITOR_COOKIE}=${OTHER}`,
      ),
    ).toBe(ID);
  });

  it("matches the cookie name exactly", () => {
    expect(getVisitorId(`x${VISITOR_COOKIE}=${ID}; ${VISITOR_COOKIE}x=${OTHER}`)).toBeUndefined();
  });

  it("returns undefined, never a made-up ID, when the cookie is missing or invalid", () => {
    for (const source of [
      undefined,
      null,
      "",
      "theme=dark",
      `${VISITOR_COOKIE}=`,
      `${VISITOR_COOKIE}=not-a-uuid`,
      `${VISITOR_COOKIE}=%E0%A4%A`, // malformed percent-encoding
      `${VISITOR_COOKIE}=0189c2a4-7b1e-7c3d-8e4f-5a6b7c8d9e0f`, // a UUIDv7, not a visitor ID
      `${VISITOR_COOKIE}=00000000-0000-4000-8000-000000000000`, // the cookieless placeholder
      new Request("https://example.com"),
      cookieStore({}),
      { headers: {} },
      { req: {} },
    ]) {
      expect(getVisitorId(source as never)).toBeUndefined();
    }
  });

  it("never throws, even when the source does", () => {
    const throwing = {
      get headers(): never {
        throw new Error("boom");
      },
    };
    expect(getVisitorId(throwing as never)).toBeUndefined();
    expect(
      getVisitorId({
        get: () => {
          throw new Error("boom");
        },
      }),
    ).toBeUndefined();
    expect(getVisitorId(42 as never)).toBeUndefined();
  });
});
