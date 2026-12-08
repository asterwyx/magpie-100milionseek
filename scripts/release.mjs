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
  const output = execFileSync(
    "git",
    ["diff-tree", "--no-commit-id", "--name-only", "-r", sha],
    { cwd, encoding: "utf8" },
  );
  return output.split(/\r?\n/).filter(Boolean);
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function versionAt(cwd, sha, file) {
  return JSON.parse(git(cwd, ["show", `${sha}:${file}`])).version;
}

export function findReleaseCommit({ before, after, cwd = process.cwd() }) {
  if (!before || !after || /^0+$/.test(before)) {
    throw new Error("a release push needs a previous main commit and its new head");
  }
  const commits = git(cwd, ["log", "--format=%H", after, "--not", before])
    .split(/\r?\n/)
    .filter(Boolean);
  const releases = commits.filter((sha) =>
    VERSION_FILES.every((file) => gitChangedFiles(sha, cwd).includes(file)));

  if (releases.length === 0) {
    throw new Error(`no commit in ${before}..${after} changed every version file (${VERSION_FILES.join(", ")})`);
  }
  if (releases.length > 1) {
    throw new Error(`more than one release commit in ${before}..${after}: ${releases.join(", ")}`);
  }

  const sha = releases[0];
  const packageVersion = versionAt(cwd, after, "package.json");
  const releaseVersion = versionAt(cwd, after, "release.json");
  const errors = checkRelease({ packageVersion, releaseVersion });
  if (errors.length) throw new Error(errors.join("; "));

  if (versionAt(cwd, sha, "package.json") !== packageVersion
    || versionAt(cwd, sha, "release.json") !== releaseVersion) {
    throw new Error(`the release commit ${sha} does not carry the version ${releaseVersion} that ${after} has`);
  }

  return { sha, version: releaseVersion };
}

function main(argv) {
  const rangeFlag = argv.indexOf("--push-range");
  const range = rangeFlag >= 0 ? argv[rangeFlag + 1] : undefined;
  if (rangeFlag >= 0 && !range) {
    console.error("release check: --push-range needs <before>..<after>");
    return 1;
  }
  if (range) {
    const parts = range.split("..");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      console.error(`release check: bad push range ${JSON.stringify(range)}`);
      return 1;
    }
    const [before, after] = parts;
    const release = findReleaseCommit({ before, after });
    console.error(`release check: ${release.version} is covered by release commit ${release.sha}`);
    console.log(argv.includes("--print-sha") ? release.sha : `release check: ${release.version} release commit ${release.sha}`);
    return 0;
  }

  const changedFlag = argv.indexOf("--changed");
  const sha = changedFlag >= 0 ? argv[changedFlag + 1] : undefined;
  if (changedFlag >= 0 && !sha) {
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
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`release check: ${error.message}`);
    process.exitCode = 1;
  }
}
