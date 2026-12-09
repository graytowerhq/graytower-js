import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync("./package.json", "utf8")) as { version: string };

export default defineConfig({
  entry: {
    index: "src/index.ts",
    edge: "src/edge.ts",
    visitor: "src/visitor.ts",
    stripe: "src/stripe.ts",
    express: "src/express.ts",
    hono: "src/hono.ts",
    fastify: "src/fastify.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  target: "es2022",
  platform: "neutral",
  splitting: false,
  sourcemap: false,
  treeshake: true,
  minify: false,
  define: { __SDK_VERSION__: JSON.stringify(version) },
});
