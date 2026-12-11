import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { acceptOf, isCandidate } from "../src/filter.js";

const { tokens } = JSON.parse(
  readFileSync(new URL("../../../openapi/crawler-user-agents.json", import.meta.url), "utf8"),
) as { tokens: string[] };

function candidate(
  userAgent: string | undefined,
  { method = "GET", pathname = "/", headers = {} as Record<string, string> } = {},
) {
  const all: Record<string, string | undefined> = { "user-agent": userAgent, ...headers };
  return isCandidate({ method, pathname, header: (name) => all[name] });
}

// Real browser user agents, including in-app browsers and a "Cubot" phone: people, never sent.
const BROWSERS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.81 Mobile Safari/537.36",
  "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Linux; Android 13; CUBOT KINGKONG 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0.35.108;FBBV/123;FBDV/iPhone16,2;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone16,2; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 659422153)",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.107 Mobile Safari/537.36 WhatsApp/2.24.22.79",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0",
];

describe("the user-agent pre-filter", () => {
  it("is fed a real token list", () => {
    expect(tokens.length).toBeGreaterThan(50);
  });

  // The rule of openapi/crawler-user-agents.json: any user agent containing a token is sent.
  it.each(tokens.filter((token) => token !== "WhatsApp"))("sends %s", (token) => {
    expect(candidate(`${token}/1.0`)).toBe(true);
    expect(candidate(`Mozilla/5.0 (compatible; ${token}/1.0)`)).toBe(true);
    expect(
      candidate(
        `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ${token.toLowerCase()}) Chrome/131.0.0.0 Safari/537.36`,
      ),
    ).toBe(true);
  });

  // The one exception: WhatsApp's in-app browser also names WhatsApp, and those are people. Its
  // link-preview fetcher leads with its name, so only that form is sent.
  it("sends WhatsApp's link-preview fetcher but not its in-app browser", () => {
    expect(tokens).toContain("WhatsApp");
    expect(candidate("WhatsApp/2.23.20.0 A")).toBe(true);
    expect(candidate("WhatsApp/2.2442.1 i")).toBe(true);
  });

  it.each(BROWSERS)("never sends a browser: %s", (userAgent) => {
    expect(candidate(userAgent)).toBe(false);
  });

  it("sends unknown bots that link their docs, HTTP tools, and requests without a user agent", () => {
    expect(candidate("SomeNewAgent/0.1 (+https://agent.example/docs)")).toBe(true);
    expect(candidate("python-requests/2.32.3")).toBe(true);
    expect(candidate("curl/8.7.1")).toBe(true);
    expect(candidate(undefined)).toBe(true);
    expect(candidate("  ")).toBe(true);
  });

  it("sends a browser user agent that carries Web Bot Auth or asks for Markdown", () => {
    const [chrome] = BROWSERS;
    expect(candidate(chrome, { headers: { "signature-agent": '"https://chatgpt.com"' } })).toBe(
      true,
    );
    expect(candidate(chrome, { headers: { accept: "text/markdown, text/html;q=0.9" } })).toBe(true);
    expect(candidate(chrome, { headers: { accept: "text/html,application/xhtml+xml" } })).toBe(
      false,
    );
  });
});

describe("the request pre-filter", () => {
  it("sends only GET and HEAD", () => {
    expect(candidate("GPTBot/1.2", { method: "HEAD" })).toBe(true);
    for (const method of ["POST", "PUT", "OPTIONS", "DELETE"]) {
      expect(candidate("GPTBot/1.2", { method })).toBe(false);
    }
  });

  it.each([
    "/_next/static/chunks/main.js",
    "/_vercel/insights/script.js",
    "/cdn-cgi/challenge-platform/h/b",
    "/assets/app.css",
    "/logo.PNG",
    "/fonts/inter.woff2",
    "/favicon.ico",
    "/manifest.webmanifest",
    "/data.json",
    "/notes.txt",
  ])("skips the static file or internal path %s", (pathname) => {
    expect(candidate("GPTBot/1.2", { pathname })).toBe(false);
  });

  it.each([
    "/",
    "/blog/pricing-guide",
    "/robots.txt",
    "/llms.txt",
    "/LLMS-FULL.TXT",
    "/sitemap.xml",
    "/sitemap-posts-1.xml",
    "/feed.xml",
    "/docs/intro.md",
    "/whitepaper.pdf",
  ])("sends the page or discovery file %s", (pathname) => {
    expect(candidate("GPTBot/1.2", { pathname })).toBe(true);
  });
});

describe("acceptOf", () => {
  it.each([
    [undefined, "other"],
    ["", "other"],
    ["*/*", "other"],
    ["text/html,application/xhtml+xml,*/*;q=0.8", "html"],
    ["text/markdown", "markdown"],
    ["text/markdown;q=0.9, text/html", "html"],
    ["text/html;q=0.5, text/markdown", "markdown"],
    ["TEXT/MARKDOWN; charset=utf-8, text/html", "markdown"],
    ["text/x-markdown", "markdown"],
    ["text/markdown;q=0, text/html", "html"],
    ["text/markdown;q=abc", "other"],
  ])("reads %j as %s", (header, expected) => {
    expect(acceptOf(header)).toBe(expected);
  });
});
