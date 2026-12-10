// Type-checks test/types/consumer.ts against the built package (dist), the way a user's project
// sees it: with the oldest supported TypeScript (5.0) and the newest, under every common
// module resolution mode.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const consumer = join(root, "test/types/consumer.ts");
// The framework middleware, checked only with the newest TypeScript: Fastify 5 and Hono 5 ship
// typings that need a newer TypeScript than 5.0.
const frameworks = join(root, "test/types/frameworks.ts");

/** The tsc binary of an installed TypeScript, found through its package.json "bin". */
function tscOf(pkg) {
  const manifest = require.resolve(`${pkg}/package.json`);
  const { bin } = require(manifest);
  return join(dirname(manifest), typeof bin === "string" ? bin : bin.tsc);
}

const compilers = {
  "TypeScript 5.0": tscOf("typescript-5.0"),
  "TypeScript latest": tscOf("typescript-latest"),
};
const modes = [
  { module: "NodeNext", moduleResolution: "NodeNext" },
  { module: "ESNext", moduleResolution: "Bundler" },
  { module: "CommonJS", moduleResolution: "Node10" },
];

const dir = mkdtempSync(join(tmpdir(), "graytower-types-"));
let failed = false;
try {
  for (const [name, tsc] of Object.entries(compilers)) {
    for (const mode of modes) {
      // TypeScript 7 removed node10 resolution; it's still checked with 5.x for older setups.
      if (mode.moduleResolution === "Node10" && name !== "TypeScript 5.0") continue;
      const config = join(dir, `tsconfig.${mode.moduleResolution}.json`);
      writeFileSync(
        config,
        JSON.stringify({
          compilerOptions: {
            ...mode,
            target: "ES2022",
            lib: ["ES2022", "DOM"],
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            types: [],
            // NodeNext and Bundler find "@graytower/node" through the package's own "exports"
            // (self-reference). Node10 predates "exports", so it's pointed at the package.
            paths:
              mode.moduleResolution === "Node10"
                ? {
                    "@graytower/node": [root],
                    "@graytower/node/visitor": [join(root, "dist/visitor.d.cts")],
                    "@graytower/node/stripe": [join(root, "dist/stripe.d.cts")],
                    "@graytower/node/express": [join(root, "dist/express.d.cts")],
                    "@graytower/node/hono": [join(root, "dist/hono.d.cts")],
                    "@graytower/node/fastify": [join(root, "dist/fastify.d.cts")],
                    "@graytower/node/proxy": [join(root, "dist/proxy.d.cts")],
                  }
                : undefined,
          },
          files: name === "TypeScript latest" ? [consumer, frameworks] : [consumer],
        }),
      );
      const label = `${name}, ${mode.moduleResolution}`;
      try {
        execFileSync(process.execPath, [tsc, "-p", config], { stdio: "pipe", cwd: root });
        console.log(`ok   ${label}`);
      } catch (error) {
        failed = true;
        console.error(
          `FAIL ${label}\n${error.stdout?.toString() ?? ""}${error.stderr?.toString() ?? ""}`,
        );
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
