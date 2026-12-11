// Fails when the API's live documents differ from the committed copies: openapi/v1.json and
// openapi/crawler-user-agents.json (the user-agent tokens @graytower/crawlers' pre-filter is
// tested against). A contract change on graytower.app then reaches the SDKs' tests and generated
// constants. CI runs it nightly and after merges to main (the live-contract job), outside the
// required check, and opens an issue when they differ.
//
// To update: copy the live documents to openapi/, run `pnpm generate` in packages/node and
// packages/crawlers, and fix what breaks.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIVE_URL = process.env.GRAYTOWER_OPENAPI_URL ?? "https://graytower.app/api/v1/openapi.json";
const openapiDir = join(dirname(fileURLToPath(import.meta.url)), "../../../openapi");
const documents = [
  { file: "v1.json", url: LIVE_URL },
  { file: "crawler-user-agents.json", url: new URL("crawler-user-agents.json", LIVE_URL).href },
];

/** Key order doesn't matter, so compare a canonical form. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

let failed = false;
for (const { file, url } of documents) {
  const response = await fetch(url, { headers: { accept: "application/json" }, redirect: "error" });
  if (!response.ok) {
    console.error(`Couldn't download ${url}: HTTP ${response.status}`);
    failed = true;
    continue;
  }
  const live = JSON.stringify(canonical(await response.json()), null, 2);
  const committed = JSON.stringify(
    canonical(JSON.parse(readFileSync(join(openapiDir, file), "utf8"))),
    null,
    2,
  );
  if (live === committed) {
    console.log(`openapi/${file} matches ${url}.`);
    continue;
  }
  const liveLines = live.split("\n");
  const committedLines = committed.split("\n");
  const first = liveLines.findIndex((line, i) => line !== committedLines[i]);
  console.error(`openapi/${file} differs from ${url}. First difference near line ${first + 1}:`);
  console.error(`  committed: ${committedLines[first]?.trim()}`);
  console.error(`  live:      ${liveLines[first]?.trim()}`);
  console.error(
    `Copy the live document to openapi/${file}, run \`pnpm generate\`, and update the SDKs.`,
  );
  failed = true;
}
process.exit(failed ? 1 : 0);
