// The same hits in every runtime: two crawler requests and one person's. Exactly two arrive.
const KEY = "Xq3v9LmZ2pRt8YwKc4NfB7hJd1SgA6eU0oTiPzVyQ5E";
const GPTBOT = "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)";
const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function runScenario(crawlers, node, baseUrl) {
  const pending = [];
  const ctx = { waitUntil: (promise) => pending.push(promise) };
  const options = { key: KEY, baseUrl, ctx };
  crawlers.trackCrawler(
    new Request("https://example.com/llms.txt?x=1", { headers: { "user-agent": GPTBOT } }),
    { ...options, response: { status: 200 }, clientIp: "::ffff:20.171.207.130" },
  );
  crawlers.trackCrawler(
    new Request("https://example.com/", { headers: { "user-agent": CHROME } }),
    options,
  );
  if (node) {
    // A finished Node.js response, as in Fastify's onResponse hook.
    node.trackNodeCrawler(
      {
        method: "HEAD",
        url: "/sitemap.xml",
        headers: { host: "example.com", "user-agent": GPTBOT },
      },
      { statusCode: 304, writableFinished: true, once() {} },
      { key: KEY, baseUrl },
    );
  } else {
    crawlers.trackCrawler(
      new Request("https://example.com/sitemap.xml", {
        method: "HEAD",
        headers: { "user-agent": GPTBOT },
      }),
      { ...options, response: { status: 304 } },
    );
  }
  await Promise.all(pending);
}
