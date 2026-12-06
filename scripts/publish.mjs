// Publishes every public workspace package whose version isn't on npm yet, with npm's own CLI:
// it supports npm trusted publishing (OIDC from GitHub Actions, no token) and attaches
// provenance. Run by the Release workflow through changesets/action, after `pnpm build`.
//
// For each package published, it creates the git tag `<name>@<version>` and prints
// "New tag: <name>@<version>", the line changesets/action reads to push tags and create
// GitHub releases.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function run(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function isPublished(name, version) {
  try {
    return run(npm, ["view", `${name}@${version}`, "version"]).trim() === version;
  } catch {
    return false; // E404: never published
  }
}

const [major, minor, patch] = run(npm, ["--version"]).trim().split(".").map(Number);
if (major < 11 || (major === 11 && (minor < 5 || (minor === 5 && patch < 1)))) {
  throw new Error("npm 11.5.1 or newer is needed for trusted publishing.");
}

for (const dir of readdirSync("packages")) {
  const cwd = join("packages", dir);
  const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  if (pkg.private) continue;
  const tag = `${pkg.name}@${pkg.version}`;
  if (isPublished(pkg.name, pkg.version)) {
    console.log(`${tag} is already on npm.`);
    continue;
  }
  // Versions like 1.0.0-beta.1 go to the "next" dist-tag, never "latest".
  const distTag = pkg.version.includes("-") ? "next" : "latest";
  execFileSync(npm, ["publish", "--provenance", "--access", "public", "--tag", distTag], {
    cwd,
    stdio: "inherit",
  });
  run("git", ["tag", tag]);
  console.log(`New tag: ${tag}`);
}
