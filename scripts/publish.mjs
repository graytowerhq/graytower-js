// Stages every public workspace package whose version isn't on npm yet, with npm's staged
// publishing: the release workflow uploads the version through trusted publishing (OIDC, no
// token) with provenance, and it stays private until a maintainer approves it with 2FA on
// npmjs.com (Staged Packages tab) or with `npm stage approve <stage-id>`.
//
// Run by the Release workflow through changesets/action, after `pnpm build`. For each package
// staged, it creates the git tag `<name>@<version>` and prints "New tag: <name>@<version>", the
// line changesets/action reads to push tags and create GitHub releases. The tag and release
// therefore appear when a version is staged, before it can be installed.
import { execFileSync, spawnSync } from "node:child_process";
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

const [major, minor] = run(npm, ["--version"]).trim().split(".").map(Number);
if (major < 11 || (major === 11 && minor < 15)) {
  throw new Error("npm 11.15.0 or newer is needed for staged publishing.");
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
  const staged = spawnSync(
    npm,
    ["stage", "publish", "--provenance", "--access", "public", "--tag", distTag],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  process.stdout.write(staged.stdout ?? "");
  process.stderr.write(staged.stderr ?? "");
  if (staged.status !== 0) {
    // A staged version keeps its version number, and this workflow's token can't list staged
    // versions. When a re-run meets the version staged earlier, npm refuses it as a conflict:
    // skip it, since its tag and release were created by that earlier run.
    if (
      /E409|EPUBLISHCONFLICT|already (exists|staged)|cannot publish over/i.test(staged.stderr ?? "")
    ) {
      console.log(`${tag} is already staged and waiting for approval on npmjs.com.`);
      continue;
    }
    throw new Error(`npm stage publish failed for ${tag}.`);
  }
  run("git", ["tag", tag]);
  console.log(`${tag} is staged. Approve it on npmjs.com (Staged Packages) to publish it.`);
  console.log(`New tag: ${tag}`);
}
