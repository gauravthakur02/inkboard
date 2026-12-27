// Bumps the app version and commits it. Pushing that commit to main publishes the release
// automatically (see .github/workflows/build.yml).
// Usage: npm run release:patch | release:minor | release:major   (or: node scripts/release.mjs 1.4.0)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const bump = process.argv[2];
if (!bump) {
  console.error("Usage: node scripts/release.mjs <patch|minor|major|x.y.z>");
  process.exit(1);
}
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "pipe", encoding: "utf8" }).trim();
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

if (run("git", ["status", "--porcelain"])) {
  console.error("Commit or stash your changes first: the release commit should contain only the version bump.");
  process.exit(1);
}
run(npm, ["version", bump, "--no-git-tag-version"]);
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
run("git", ["add", "package.json", "package-lock.json"]);
run("git", ["commit", "-m", `Release v${version}`]);
console.log(`Committed "Release v${version}".\nPush to main to publish it:  git push origin main`);
