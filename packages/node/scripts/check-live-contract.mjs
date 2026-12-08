// Fails when the API's live OpenAPI document differs from the committed openapi/v1.json, so a
// contract change on graytower.app reaches the SDK's tests and generated constants. CI runs it
// nightly and after merges to main (the live-contract job), outside the required check, and
// opens an issue when they differ.
//
// To update: copy the live document to openapi/v1.json, run `pnpm generate`, and fix what breaks.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIVE_URL = process.env.GRAYTOWER_OPENAPI_URL ?? "https://graytower.app/api/v1/openapi.json";
const committedPath = join(dirname(fileURLToPath(import.meta.url)), "../../../openapi/v1.json");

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

const response = await fetch(LIVE_URL, {
  headers: { accept: "application/json" },
  redirect: "error",
});
if (!response.ok) {
  console.error(`Couldn't download ${LIVE_URL}: HTTP ${response.status}`);
  process.exit(1);
}
const live = JSON.stringify(canonical(await response.json()), null, 2);
const committed = JSON.stringify(
  canonical(JSON.parse(readFileSync(committedPath, "utf8"))),
  null,
  2,
);

if (live !== committed) {
  const liveLines = live.split("\n");
  const committedLines = committed.split("\n");
  const first = liveLines.findIndex((line, i) => line !== committedLines[i]);
  console.error(
    `openapi/v1.json differs from ${LIVE_URL}. First difference near line ${first + 1}:`,
  );
  console.error(`  committed: ${committedLines[first]?.trim()}`);
  console.error(`  live:      ${liveLines[first]?.trim()}`);
  console.error(
    "Copy the live document to openapi/v1.json, run `pnpm generate`, and update the SDK.",
  );
  process.exit(1);
}
console.log(`openapi/v1.json matches ${LIVE_URL}.`);
