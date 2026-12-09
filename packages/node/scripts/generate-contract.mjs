// Generates src/generated/contract.ts from the committed OpenAPI document, so
// the SDK's limits, patterns, and retry rules are never copied by hand.
//
//   node scripts/generate-contract.mjs          write the file
//   node scripts/generate-contract.mjs --check  fail if the file is out of date
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const specPath = join(here, "../../../openapi/v1.json");
const outPath = join(here, "../src/generated/contract.ts");

const spec = JSON.parse(readFileSync(specPath, "utf8"));
const schemas = spec.components.schemas;
const event = schemas.EventOperation.properties;
const payment = schemas.PaymentAttributionRequest.properties;
const identify = schemas.IdentifyOperation.properties;

function required(value, what) {
  if (value === undefined || value === null) throw new Error(`OpenAPI spec is missing ${what}`);
  return value;
}

/**
 * A property's pattern, with its `not: { pattern }` (if any) folded in as a lookahead, so
 * one RegExp accepts exactly what the schema accepts.
 */
function patternOf(property, what) {
  const pattern = required(property?.pattern, `${what}.pattern`);
  const not = property.not?.pattern;
  if (not === undefined) return pattern;
  if (!pattern.startsWith("^") || !not.startsWith("^")) {
    throw new Error(`Can't combine the patterns of ${what}: both must start with ^`);
  }
  return `^(?!${not.slice(1)})${pattern.slice(1)}`;
}

/** Reads N from a `{1,N}` quantifier, the only place the spec states some lengths. */
function maxFromPattern(pattern, what) {
  const match = /\{1,(\d+)\}/.exec(required(pattern, what));
  if (!match) throw new Error(`Can't read a maximum length from the pattern of ${what}`);
  return Number(match[1]);
}

const limits = required(spec["x-graytower-limits"], "x-graytower-limits");
const retry = required(spec["x-graytower-retry"], "x-graytower-retry");
const errorCodes = required(
  schemas.Error.properties.error.properties.code.enum,
  "Error.error.code enum",
);

for (const code of errorCodes) {
  if (!(code in retry)) throw new Error(`x-graytower-retry has no rule for ${code}`);
}

const contract = {
  apiVersion: spec.info.version,
  limits: {
    singleBodyBytes: limits.singleBodyBytes,
    batchBodyBytes: limits.batchBodyBytes,
    batchOperations: limits.batchOperations,
    operationBytes: limits.operationBytes,
    eventNameMaxLength: maxFromPattern(event.type.pattern, "EventOperation.type"),
    paramsMaxCount: required(event.params.maxProperties, "params.maxProperties"),
    paramKeyMaxLength: maxFromPattern(event.params.propertyNames.pattern, "params keys"),
    paramValueMaxLength: required(event.params.additionalProperties.maxLength, "params values"),
    stripeIdMaxLength: required(payment.paymentIntentId.maxLength, "paymentIntentId.maxLength"),
    userIdMaxLength: required(payment.userId.maxLength, "userId.maxLength"),
    emailMaxLength: required(identify.email.maxLength, "IdentifyOperation.email.maxLength"),
  },
  patterns: {
    eventId: required(event.eventId.pattern, "eventId.pattern"),
    anonymousId: patternOf(event.anonymousId, "anonymousId"),
    paymentIntentId: required(payment.paymentIntentId.pattern, "paymentIntentId.pattern"),
    checkoutSessionId: required(payment.checkoutSessionId.pattern, "checkoutSessionId.pattern"),
    visitorId: required(payment.visitorId.pattern, "visitorId.pattern"),
  },
  retry,
};

const output = `// Generated from openapi/v1.json by scripts/generate-contract.mjs. Don't edit.
// Run \`pnpm generate\` after updating the spec.

export const API_VERSION = ${JSON.stringify(contract.apiVersion)};

export const LIMITS = ${JSON.stringify(contract.limits, null, 2)} as const;

export const PATTERNS = {
${Object.entries(contract.patterns)
  .map(([key, source]) => `  ${key}: new RegExp(${JSON.stringify(source)}),`)
  .join("\n")}
};

/** How to handle each API error code: never retry, retry, or retry only after Retry-After. */
export const RETRY_RULES = ${JSON.stringify(contract.retry, null, 2)} as const;

export type ApiErrorCode = keyof typeof RETRY_RULES;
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
