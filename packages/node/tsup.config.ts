import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync("./package.json", "utf8")) as { version: string };

/**
 * `@graytower/node/next` imports the client from `./index.js` in the source (so it type-checks and
 * tests without a build), but the build makes it `import "@graytower/node"`: the app and the
 * helpers then share one copy of the client, and the bundler picks the Node or the Edge entry.
 */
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
    build.onResolve({ filter: /^\.\/index\.js$/ }, (args) =>
      basename(args.importer) === "next.ts"
        ? { path: "@graytower/node", external: true }
        : undefined,
    );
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
