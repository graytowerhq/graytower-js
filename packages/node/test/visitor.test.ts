import { describe, expect, it } from "vitest";
import { crossDomainUrl, getVisitorId, VISITOR_COOKIE, VISITOR_PARAM } from "../src/visitor.js";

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

describe("crossDomainUrl", () => {
  const visitorId = ID;

  it("adds _gt_vid to a link to another domain", () => {
    expect(VISITOR_PARAM).toBe("_gt_vid");
    expect(crossDomainUrl("https://checkout.example.net/pay", { visitorId })).toBe(
      `https://checkout.example.net/pay?_gt_vid=${ID}`,
    );
  });

  it("keeps the other parameters, their encoding, and the fragment", () => {
    expect(
      crossDomainUrl("https://example.net/pay?utm_source=docs&q=a%20b&plus=a+b&flag#card", {
        visitorId,
      }),
    ).toBe(`https://example.net/pay?utm_source=docs&q=a%20b&plus=a+b&flag&_gt_vid=${ID}#card`);
  });

  it("matches what the browser script sends for the same link", () => {
    const built = new URL(
      crossDomainUrl("https://example.net/pay?utm_source=docs#card", { visitorId }),
    );
    const browser = new URL("https://example.net/pay?utm_source=docs#card");
    browser.searchParams.set("_gt_vid", ID);
    expect(built.href).toBe(browser.href);
  });

  it("replaces Graytower parameters already in the URL, so the link carries only this visitor", () => {
    const url =
      `https://example.net/pay?_gt_vid=${OTHER}&a=1&_gt_sid=${OTHER}&_gt_sst=1&_gt_sn=2` +
      `&_gt_fs=2026-01-01&_gt_sa=x&%5Fgt%5Fvid=${OTHER}&_gt_vid`;
    expect(crossDomainUrl(url, { visitorId })).toBe(`https://example.net/pay?a=1&_gt_vid=${ID}`);
  });

  it("accepts a URL object and leaves it unchanged", () => {
    const url = new URL("https://example.net/pay?a=1");
    expect(crossDomainUrl(url, { visitorId })).toBe(`https://example.net/pay?a=1&_gt_vid=${ID}`);
    expect(url.href).toBe("https://example.net/pay?a=1");
  });

  it("works for http and for ports, IPs and localhost", () => {
    expect(crossDomainUrl("http://localhost:3000/", { visitorId })).toBe(
      `http://localhost:3000/?_gt_vid=${ID}`,
    );
    expect(crossDomainUrl("http://127.0.0.1:8080/a?", { visitorId })).toBe(
      `http://127.0.0.1:8080/a?_gt_vid=${ID}`,
    );
  });

  it("returns the URL unchanged without a valid visitor ID", () => {
    const url = "https://example.net/pay?a=1";
    for (const id of [
      undefined,
      null,
      "",
      "not-a-uuid",
      "0189c2a4-7b1e-7c3d-8e4f-5a6b7c8d9e0f", // a UUIDv7
      "00000000-0000-4000-8000-000000000000", // the cookieless placeholder
      `${ID}&evil=1`,
    ]) {
      expect(crossDomainUrl(url, { visitorId: id })).toBe(url);
    }
    expect(crossDomainUrl(url, undefined as never)).toBe(url);
  });

  it("returns the URL unchanged when it isn't an absolute http(s) URL", () => {
    for (const url of [
      "/pay",
      "pay?a=1",
      "mailto:a@example.net",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(crossDomainUrl(url, { visitorId })).toBe(url);
    }
  });

  it("never throws", () => {
    const hostile = {
      toString(): never {
        throw new Error("boom");
      },
    };
    expect(crossDomainUrl(hostile as never, { visitorId })).toBe("");
    expect(
      crossDomainUrl("https://example.net/", {
        get visitorId(): never {
          throw new Error("boom");
        },
      }),
    ).toBe("https://example.net/");
  });
});
