import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const VERSION_FILES = ["release.json", "package.json", "CHANGELOG.md"];

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function versionOf(value, source) {
  if (typeof value !== "string" || !SEMVER.test(value)) {
    throw new Error(`${source}: invalid semantic version ${JSON.stringify(value)}`);
  }
  return value;
}

export function changelogSection(changelog, version) {
  const heading = new RegExp(`^##\\s*(?:\\[${escapeRegExp(version)}\\]|${escapeRegExp(version)})(?:\\s|$)`);
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) throw new Error(`CHANGELOG.md: no section for ${version}`);
  let end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  if (end < 0) end = lines.length;
  const notes = lines.slice(start + 1, end).join("\n").trim();
  if (!notes) throw new Error(`CHANGELOG.md: section ${version} is empty`);
  return notes;
}

export function checkRelease({ release, manifest, changelog }) {
  const version = versionOf(release?.version, "release.json");
  const packageVersion = versionOf(manifest?.version, "package.json");
  if (version !== packageVersion) {
    throw new Error(`release.json ${version} does not match package.json ${packageVersion}`);
  }
  return { version, notes: changelogSection(changelog, version) };
}

export function missingVersionFiles(files) {
  const changed = new Set(files);
  return VERSION_FILES.filter((file) => !changed.has(file));
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function changedFiles(range) {
  const output = git("diff", "--name-only", range);
  return output ? output.split(/\r?\n/).filter(Boolean) : [];
}

export function checkReleaseRange(range) {
  if (!range) throw new Error("--range needs a git revision range");
  const files = changedFiles(range);
  if (!files.includes("release.json")) return { release: false };

  const missing = missingVersionFiles(files);
  if (missing.length) {
    throw new Error(`release range ${range} does not change ${missing.join(", ")}`);
  }

  const commits = git("log", "--format=%H", range, "--", "release.json").split(/\r?\n/).filter(Boolean);
  if (!commits.length) throw new Error(`no commit in ${range} changes release.json`);
  for (const commit of commits) {
    const commitFiles = git("diff", "--name-only", `${commit}^`, commit).split(/\r?\n/).filter(Boolean);
    const commitMissing = missingVersionFiles(commitFiles);
    if (commitMissing.length) {
      throw new Error(`release commit ${commit} does not change ${commitMissing.join(", ")}`);
    }
  }
  return { release: true };
}

function readJson(url, source) {
  try {
    return JSON.parse(readFileSync(url, "utf8"));
  } catch (error) {
    throw new Error(`${source}: ${error.message}`);
  }
}

function loadRelease() {
  const root = new URL("../", import.meta.url);
  const release = readJson(new URL("release.json", root), "release.json");
  const manifest = readJson(new URL("package.json", root), "package.json");
  const changelog = readFileSync(new URL("CHANGELOG.md", root), "utf8");
  return checkRelease({ release, manifest, changelog });
}

async function main() {
  const [command, argument] = process.argv.slice(2);
  const release = loadRelease();
  if (command === "--version") {
    process.stdout.write(`${release.version}\n`);
    return;
  }
  if (command === "--notes") {
    process.stdout.write(`${release.notes}\n`);
    return;
  }
  if (command === "--range") {
    const result = checkReleaseRange(argument);
    process.stdout.write(`${result.release ? "release" : "not a release push"}: ${release.version}\n`);
    return;
  }
  if (command) throw new Error(`unknown option ${command}`);
  process.stdout.write(`ok: ${release.version}\n`);
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : "";
if (invoked === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`check-release: ${error.message}`);
    process.exitCode = 1;
  });
}
