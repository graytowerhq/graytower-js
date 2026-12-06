/**
 * Runtime detection from globals only, safe on every runtime. Node itself is recognised by
 * the Node entry point, the only place that reads `process`.
 */
export function detectRuntime(): { name: string; version: string } | undefined {
  const g = globalThis as {
    Bun?: { version?: string };
    Deno?: { version?: { deno?: string } };
    EdgeRuntime?: unknown;
    navigator?: { userAgent?: string };
  };
  if (g.Bun) return { name: "bun", version: g.Bun.version ?? "unknown" };
  if (g.Deno) return { name: "deno", version: g.Deno.version?.deno ?? "unknown" };
  if (g.navigator?.userAgent === "Cloudflare-Workers")
    return { name: "workerd", version: "unknown" };
  if (typeof g.EdgeRuntime === "string") return { name: "edge-light", version: g.EdgeRuntime };
  return undefined;
}

/**
 * Environment variables set by serverless platforms that run plain Node, where a function is
 * frozen as soon as it responds, so a 5-second flush timer would never fire.
 */
export const SERVERLESS_ENV = [
  "AWS_LAMBDA_FUNCTION_NAME", // AWS Lambda
  "VERCEL", // Vercel Functions
  "NETLIFY", // Netlify Functions
  "K_SERVICE", // Google Cloud Run and Cloud Functions (2nd gen)
  "FUNCTION_TARGET", // Google Cloud Functions
  "FUNCTIONS_WORKER_RUNTIME", // Azure Functions
  "DENO_DEPLOYMENT_ID", // Deno Deploy
] as const;
