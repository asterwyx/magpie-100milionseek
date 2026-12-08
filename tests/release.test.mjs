import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkRelease, findReleaseCommit, VERSION_FILES } from "../scripts/release.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function repoWith(commits) {
  const cwd = await mkdtemp(join(tmpdir(), "release-test-"));
  git(cwd, "init", "-b", "main");
  git(cwd, "config", "user.name", "Release Test");
  git(cwd, "config", "user.email", "release@example.com");
  const writeVersion = async (version) => {
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "test", version }));
    await writeFile(join(cwd, "release.json"), JSON.stringify({ version }));
  };
  await writeVersion("0.2.0");
  await writeFile(join(cwd, "README.md"), "base\n");
  git(cwd, "add", ".");
  git(cwd, "commit", "-m", "base");
  const base = git(cwd, "rev-parse", "HEAD");
  let head = base;
  for (const step of commits) {
    if (step.version) await writeVersion(step.version);
    if (step.readme) await writeFile(join(cwd, "README.md"), `${step.readme}\n`);
    if (step.extra) await writeFile(join(cwd, step.extra), `${step.message}\n`);
    git(cwd, "add", ".");
    git(cwd, "commit", "-m", step.message);
    head = git(cwd, "rev-parse", "HEAD");
  }
  return { cwd, base, head, cleanup: () => rm(cwd, { recursive: true, force: true }) };
}

test("a matching release that changes every version file passes", () => {
  assert.deepEqual(VERSION_FILES, ["package.json", "release.json"]);
  assert.deepEqual(checkRelease({
    packageVersion: "0.2.1",
    releaseVersion: "0.2.1",
    changedFiles: VERSION_FILES,
  }), []);
});

test("a version mismatch is refused", () => {
  const errors = checkRelease({
    packageVersion: "0.2.1",
    releaseVersion: "0.2.0",
    changedFiles: VERSION_FILES,
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /does not match/);
});

test("a release commit missing a version file is refused", () => {
  assert.deepEqual(checkRelease({
    packageVersion: "0.2.1",
    releaseVersion: "0.2.1",
    changedFiles: ["package.json"],
  }), ["the release commit did not change release.json"]);
});

test("an invalid semver is refused", () => {
  assert.deepEqual(checkRelease({
    packageVersion: "0.2.1",
    releaseVersion: "v0.2.1",
  }), [
    'release.json version "v0.2.1" is not a plain semver',
    "release.json version v0.2.1 does not match package.json version 0.2.1",
  ]);
});

test("manual checks without a commit compare the manifest only", () => {
  assert.deepEqual(checkRelease({
    packageVersion: "0.2.1",
    releaseVersion: "0.2.1",
  }), []);
});

test("the release workflow resolves the release commit and checks it before publishing", async () => {
  const workflow = await readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /paths:\s*\n\s*- release\.json/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /git tag --sort=-v:refname --merged HEAD --list 'v\*'/);
  assert.match(workflow, /--push-range "\$BEFORE\.\.\$AFTER" --print-sha/);
  assert.match(workflow, /run: node scripts\/release\.mjs --changed "\$RELEASE_SHA"/);
  assert.match(workflow, /--target "\$GITHUB_SHA"/);
  assert.doesNotMatch(workflow, /--changed "\$GITHUB_SHA"/);
});

test("a rebase push finds the earlier version commit, not the final docs commit", async () => {
  const repo = await repoWith([
    { version: "0.2.1", message: "release 0.2.1" },
    { readme: "guard", message: "docs only" },
  ]);
  try {
    assert.deepEqual(findReleaseCommit({ before: repo.base, after: repo.head, cwd: repo.cwd }), {
      sha: git(repo.cwd, "rev-parse", "HEAD^"),
      version: "0.2.1",
    });
  } finally {
    await repo.cleanup();
  }
});

test("a push without a commit changing both version files is refused", async () => {
  const repo = await repoWith([
    { readme: "docs only", message: "docs only" },
  ]);
  try {
    assert.throws(
      () => findReleaseCommit({ before: repo.base, after: repo.head, cwd: repo.cwd }),
      /no commit .* changed every version file/,
    );
  } finally {
    await repo.cleanup();
  }
});

test("a release commit whose version differs from the final tree is refused", async () => {
  const repo = await repoWith([
    { version: "0.2.1", message: "release 0.2.1" },
  ]);
  try {
    await writeFile(join(repo.cwd, "package.json"), JSON.stringify({ name: "test", version: "0.2.2" }));
    git(repo.cwd, "add", "package.json");
    git(repo.cwd, "commit", "-m", "package only");
    const after = git(repo.cwd, "rev-parse", "HEAD");
    assert.throws(
      () => findReleaseCommit({ before: repo.base, after, cwd: repo.cwd }),
      /does not match/,
    );
  } finally {
    await repo.cleanup();
  }
});

test("two release commits in one range are refused", async () => {
  const repo = await repoWith([
    { version: "0.2.1", message: "release 0.2.1" },
    { version: "0.2.2", message: "release 0.2.2" },
  ]);
  try {
    assert.throws(
      () => findReleaseCommit({ before: repo.base, after: repo.head, cwd: repo.cwd }),
      /more than one release commit/,
    );
  } finally {
    await repo.cleanup();
  }
});
