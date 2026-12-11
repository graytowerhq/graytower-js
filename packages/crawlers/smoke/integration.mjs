// Sends one crawler hit from the built package to a real Graytower deployment and checks the
// API accepted it (202). Needs GRAYTOWER_CI_BASE_URL, GRAYTOWER_CI_WRITE_KEY (the write key of a
// CI website on a paid plan, allowed by the API's crawler-ingest switch) and
// GRAYTOWER_CI_HOSTNAME (one of that website's domains).
import { trackCrawler } from "../dist/index.js";

const baseUrl = process.env.GRAYTOWER_CI_BASE_URL;
const key = process.env.GRAYTOWER_CI_WRITE_KEY;
const hostname = process.env.GRAYTOWER_CI_HOSTNAME;
if (!baseUrl || !key || !hostname) {
  throw new Error("Set GRAYTOWER_CI_BASE_URL, GRAYTOWER_CI_WRITE_KEY and GRAYTOWER_CI_HOSTNAME.");
}

// Watch the package's one request and its answer, without changing either.
const realFetch = globalThis.fetch;
let status;
globalThis.fetch = async (...args) => {
  const response = await realFetch(...args);
  status = response.status;
  if (status !== 202) console.error(await response.clone().text());
  return response;
};

const pending = [];
trackCrawler(
  new Request(`https://${hostname}/llms.txt`, {
    headers: { "user-agent": "Graytower-Test/1.0 (+https://graytower.app/crawlers)" },
  }),
  {
    key,
    baseUrl,
    ctx: { waitUntil: (promise) => pending.push(promise) },
    response: { status: 200 },
  },
);
await Promise.all(pending);
if (status !== 202) {
  console.error(`The API answered ${status ?? "nothing"}, expected 202.`);
  process.exit(1);
}
console.log("ok   crawler hit accepted (202)");
