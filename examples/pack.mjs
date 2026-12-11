// Packs packages/node and packages/crawlers into examples/.pack (graytower-node.tgz and
// graytower-crawlers.tgz), the files the examples install, and leaves each tarball's integrity
// hash out of the examples' lockfiles: it changes with every build, and npm refuses a hash that
// doesn't match. Every other dependency stays pinned by the lockfiles, so `npm ci` in an example
// installs exactly what was committed.
//
//   pnpm --filter @graytower/node --filter @graytower/crawlers build && node examples/pack.mjs
import { execSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const pack = join(here, ".pack");
const examples = ["next", "express", "hono", "worker"];
const packages = [
  { name: "@graytower/node", folder: "node", file: "graytower-node.tgz" },
  { name: "@graytower/crawlers", folder: "crawlers", file: "graytower-crawlers.tgz" },
];

rmSync(pack, { recursive: true, force: true });
mkdirSync(pack);
for (const { folder, file } of packages) {
  // Each into its own folder first, so the two tarballs can't be mistaken for each other.
  const out = mkdtempSync(join(pack, `${folder}-`));
  // One command string: npm is a script (npm.cmd) on Windows, so it runs through the shell.
  execSync(`npm pack --silent --pack-destination "${out}"`, {
    cwd: join(here, "../packages", folder),
    stdio: ["ignore", "ignore", "inherit"],
  });
  const [tarball] = readdirSync(out).filter((name) => name.endsWith(".tgz"));
  if (!tarball) throw new Error(`npm pack produced no tarball for packages/${folder}`);
  renameSync(join(out, tarball), join(pack, file));
  rmSync(out, { recursive: true });
  console.log(`packed ${tarball} as examples/.pack/${file}`);
}

for (const example of examples) {
  const file = join(here, example, "package-lock.json");
  const lock = JSON.parse(readFileSync(file, "utf8"));
  let changed = false;
  for (const { name } of packages) {
    const entry = lock.packages?.[`node_modules/${name}`];
    if (entry?.integrity) {
      delete entry.integrity;
      changed = true;
    }
  }
  if (changed) writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
}
