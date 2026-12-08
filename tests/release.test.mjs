import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkRelease, VERSION_FILES } from "../scripts/release.mjs";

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

test("the release workflow cannot be dispatched manually or skip the commit check", async () => {
  const workflow = await readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /workflow_dispatch/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /paths:\s*\n\s*- release\.json/);
  assert.match(workflow, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /run: node scripts\/release\.mjs --changed "\$GITHUB_SHA"/);
});
