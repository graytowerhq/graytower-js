// Packs packages/node into examples/.pack/graytower-node.tgz, the file every example installs,
// and leaves the tarball's integrity hash out of the examples' lockfiles: it changes with every
// build of the SDK, and npm refuses a hash that doesn't match. Every other dependency stays
// pinned by the lockfiles, so `npm ci` in an example installs exactly what was committed.
//
//   pnpm --filter @graytower/node build && node examples/pack.mjs
import { execSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const pack = join(here, ".pack");
const examples = ["next", "express", "hono", "worker"];

rmSync(pack, { recursive: true, force: true });
mkdirSync(pack);
// One command string: npm is a script (npm.cmd) on Windows, so it runs through the shell.
execSync(`npm pack --silent --pack-destination "${pack}"`, {
  cwd: join(here, "../packages/node"),
  stdio: ["ignore", "ignore", "inherit"],
});
const [tarball] = readdirSync(pack).filter((file) => file.endsWith(".tgz"));
if (!tarball) throw new Error("npm pack produced no tarball");
renameSync(join(pack, tarball), join(pack, "graytower-node.tgz"));
console.log(`packed ${tarball} as examples/.pack/graytower-node.tgz`);

for (const name of examples) {
  const file = join(here, name, "package-lock.json");
  const lock = JSON.parse(readFileSync(file, "utf8"));
  const entry = lock.packages?.["node_modules/@graytower/node"];
  if (entry?.integrity) {
    delete entry.integrity;
    writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
  }
}
