import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync("./package.json", "utf8")) as { version: string };

/**
 * Some entries import the client (`./index.js`) or the proxy (`./proxy.js`) from the source, so
 * they type-check and test without a build, but the build imports them from the package:
 * `@graytower/node` and `@graytower/node/proxy`. The app and the helpers then share one copy of
 * each, and the bundler picks the Node or the Edge entry.
 */
const fromPackage: Record<string, { target: string; importers: string[] }> = {
  "./index.js": { target: "@graytower/node", importers: ["next.ts"] },
  "./proxy.js": {
    target: "@graytower/node/proxy",
    importers: ["next.ts", "express.ts", "hono.ts", "fastify.ts"],
  },
};
const clientFromPackage = {
  name: "client-from-package",
  setup(build: {
    onResolve(
      options: { filter: RegExp },
      callback: (args: {
        path: string;
        importer: string;
      }) => { path: string; external: boolean } | undefined,
    ): void;
  }) {
    build.onResolve({ filter: /^\.\/(index|proxy)\.js$/ }, (args) => {
      const entry = fromPackage[args.path];
      return entry?.importers.includes(basename(args.importer))
        ? { path: entry.target, external: true }
        : undefined;
    });
  },
};

export default defineConfig({
  entry: {
    index: "src/index.ts",
    edge: "src/edge.ts",
    visitor: "src/visitor.ts",
    stripe: "src/stripe.ts",
    express: "src/express.ts",
    hono: "src/hono.ts",
    fastify: "src/fastify.ts",
    next: "src/next.ts",
    proxy: "src/proxy.ts",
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
  esbuildPlugins: [clientFromPackage],
  define: { __SDK_VERSION__: JSON.stringify(version) },
});
