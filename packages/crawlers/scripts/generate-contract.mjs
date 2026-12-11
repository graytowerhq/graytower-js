// Generates src/generated/contract.ts from the committed OpenAPI document, so the package's
// limits and patterns for POST /api/v1/crawler-hits are never copied by hand.
//
//   node scripts/generate-contract.mjs          write the file
//   node scripts/generate-contract.mjs --check  fail if the file is out of date
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const spec = JSON.parse(readFileSync(join(here, "../../../openapi/v1.json"), "utf8"));
const outPath = join(here, "../src/generated/contract.ts");

function required(value, what) {
  if (value === undefined || value === null) throw new Error(`OpenAPI spec is missing ${what}`);
  return value;
}

const hit = required(spec.components.schemas.CrawlerHitRequest, "CrawlerHitRequest").properties;
const signature = hit.signature.properties;
const ip = required(hit.ip?.anyOf, "CrawlerHitRequest.ip.anyOf");
const ipPattern = (format) =>
  required(ip.find((option) => option.format === format)?.pattern, `ip ${format} pattern`);

const contract = {
  limits: {
    bodyBytes: required(spec["x-graytower-limits"]?.singleBodyBytes, "singleBodyBytes"),
    url: required(hit.url.maxLength, "url.maxLength"),
    userAgent: required(hit.userAgent.maxLength, "userAgent.maxLength"),
    signatureAgent: required(signature.agent.maxLength, "signature.agent.maxLength"),
    signatureInput: required(signature.input.maxLength, "signature.input.maxLength"),
    signature: required(signature.signature.maxLength, "signature.signature.maxLength"),
    targetUri: required(signature.targetUri.maxLength, "signature.targetUri.maxLength"),
  },
  patterns: {
    key: required(hit.key.pattern, "key.pattern"),
    ipv4: ipPattern("ipv4"),
    ipv6: ipPattern("ipv6"),
  },
};

const output = `// Generated from openapi/v1.json by scripts/generate-contract.mjs. Don't edit.
// Run \`pnpm generate\` after updating the spec.

export const LIMITS = ${JSON.stringify(contract.limits, null, 2)} as const;

export const PATTERNS = {
${Object.entries(contract.patterns)
  .map(([key, source]) => `  ${key}: new RegExp(${JSON.stringify(source)}),`)
  .join("\n")}
};
`;

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(outPath, "utf8");
  } catch {}
  if (current.replace(/\r\n/g, "\n") !== output) {
    console.error("src/generated/contract.ts is out of date. Run `pnpm generate`.");
    process.exit(1);
  }
  console.log("src/generated/contract.ts is up to date.");
} else {
  writeFileSync(outPath, output);
  console.log("Wrote src/generated/contract.ts");
}
