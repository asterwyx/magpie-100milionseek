import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const VERSION_FILES = ["package.json", "release.json"];

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

export function checkRelease({ packageVersion, releaseVersion, changedFiles }) {
  const errors = [];
  if (!SEMVER.test(String(releaseVersion ?? ""))) {
    errors.push(`release.json version ${JSON.stringify(releaseVersion)} is not a plain semver`);
  }
  if (releaseVersion !== packageVersion) {
    errors.push(`release.json version ${releaseVersion} does not match package.json version ${packageVersion}`);
  }
  if (changedFiles) {
    for (const file of VERSION_FILES) {
      if (!changedFiles.includes(file)) errors.push(`the release commit did not change ${file}`);
    }
  }
  return errors;
}

export function gitChangedFiles(sha, cwd = process.cwd()) {
  const output = execFileSync("git", ["diff", "--name-only", `${sha}^1`, sha], { cwd, encoding: "utf8" });
  return output.split(/\r?\n/).filter(Boolean);
}

function main(argv) {
  const flag = argv.indexOf("--changed");
  const sha = flag >= 0 ? argv[flag + 1] : undefined;
  if (flag >= 0 && !sha) {
    console.error("release check: --changed needs a commit SHA");
    return 1;
  }
  const manifest = JSON.parse(readFileSync("release.json", "utf8"));
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const changedFiles = sha ? gitChangedFiles(sha) : undefined;
  const errors = checkRelease({
    packageVersion: pkg.version,
    releaseVersion: manifest.version,
    changedFiles,
  });
  if (errors.length) {
    for (const error of errors) console.error(`release check: ${error}`);
    return 1;
  }
  console.log(`release check: ${manifest.version} is consistent${changedFiles ? " and covers every version file" : ""}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
