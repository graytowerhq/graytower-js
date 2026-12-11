// Decides, with no I/O, whether a request could be from a crawler, AI fetcher or agent. It runs on
// every request of the customer's site and can't be fixed after release, so it errs broad: the
// server does the precise classification. A human browser must never match.

/**
 * User agents of crawlers, fetchers, monitors, previews and HTTP tools. Kept in step with
 * Graytower's own browser bot filter. A test fails if a token in openapi/crawler-user-agents.json
 * doesn't match.
 */
const BOT_USER_AGENT = new RegExp(
  [
    // Crawlers that name themselves: Googlebot, GPTBot, ClaudeBot... "Cubot" is a phone brand.
    "(?<!cu)bot(?![a-z])",
    "crawl",
    "spider",
    "slurp",
    "scrapy",
    "archiver",
    "headless",
    "phantomjs",
    "puppeteer",
    "playwright",
    "selenium",
    "webdriver",
    "lighthouse",
    "pagespeed",
    "gtmetrix",
    String.raw`\bptst\b`,
    "pingdom",
    "statuscake",
    // Fetchers and agents without "bot" in their name.
    "facebookexternalhit",
    "facebookcatalog",
    "meta-external",
    "bingpreview",
    "mediapartners-google",
    "feedfetcher-google",
    "google-",
    "googleother",
    "googlemessages",
    "google web preview",
    "chatgpt-user",
    "perplexity-user",
    "claude-user",
    "mistralai-user",
    "amzn-user",
    "ahrefssiteaudit",
    "graytower-test",
    // WhatsApp's link-preview fetcher leads with its name; its in-app browser, used by people,
    // starts with Mozilla/ like any browser.
    String.raw`^whatsapp\/`,
    // Bots link their documentation; browsers never carry a URL.
    String.raw`https?:\/\/`,
    // HTTP clients and scripting runtimes, which lead their user agent.
    String.raw`^(?:curl|wget|python|java\/|go-http-client|okhttp|axios|node-fetch|node$|undici|libwww|apache-httpclient|postmanruntime|insomnia|aiohttp|httpx|deno\/|bun\/|ruby|php|guzzlehttp|dart)`,
  ].join("|"),
  "i",
);

/** Framework and platform internals: never pages. */
const INTERNAL_PATH = /^\/(?:_next|_vercel|__nextjs[^/]*|_astro|_nuxt|@vite|@fs|cdn-cgi)\//;

/** Static files. XML (sitemaps, feeds), Markdown and PDF aren't here: crawlers read them as content. */
const STATIC_FILE =
  /\.(?:m?js|cjs|css|map|json|webmanifest|png|jpe?g|gif|svg|ico|webp|avif|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|ogg|m4a|wasm|zip|gz|br|txt)$/i;

/** Text files crawlers look for, which the static-file rule would otherwise skip. */
const DISCOVERY_FILE = /^\/(?:robots|llms|llms-full)\.txt$/i;

export interface RequestFacts {
  method: string;
  pathname: string;
  header(name: string): string | null | undefined;
}

export function isCandidate(request: RequestFacts): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const path = request.pathname;
  if (INTERNAL_PATH.test(path)) return false;
  if (STATIC_FILE.test(path) && !DISCOVERY_FILE.test(path)) return false;
  const userAgent = request.header("user-agent")?.trim();
  return (
    !userAgent ||
    BOT_USER_AGENT.test(userAgent) ||
    Boolean(request.header("signature-agent")) ||
    acceptOf(request.header("accept")) === "markdown"
  );
}

/** What the Accept header prefers: Markdown (at least as much as HTML), HTML, or neither. */
export function acceptOf(header: string | null | undefined): "html" | "markdown" | "other" {
  let markdown = 0;
  let html = 0;
  for (const part of (header ?? "").slice(0, 1024).split(",")) {
    const [type = "", ...params] = part.split(";");
    const q = params.find((param) => param.trim().toLowerCase().startsWith("q="));
    const weight = q === undefined ? 1 : Number(q.trim().slice(2));
    if (!(weight > 0)) continue;
    const mediaType = type.trim().toLowerCase();
    if (mediaType === "text/markdown" || mediaType === "text/x-markdown") {
      markdown = Math.max(markdown, weight);
    } else if (mediaType === "text/html") {
      html = Math.max(html, weight);
    }
  }
  if (markdown > 0 && markdown >= html) return "markdown";
  return html > 0 ? "html" : "other";
}
