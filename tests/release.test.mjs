import assert from "node:assert/strict";
import test from "node:test";
import { changelogSection, checkRelease, missingVersionFiles, versionOf } from "../scripts/check-release.mjs";

const release = { version: "0.2.1" };
const manifest = { version: "0.2.1" };
const changelog = "# Changelog\n\n## [0.2.1] - 2026-12-08\n\n- P1: fix sign-in handling.\n\n## [0.2.0] - 2026-12-02\n\n- Older release.\n";

test("release, package and changelog versions agree", () => {
  const result = checkRelease({ release, manifest, changelog });
  assert.equal(result.version, "0.2.1");
  assert.match(result.notes, /P1: fix sign-in handling/);
  assert.doesNotMatch(result.notes, /Older release/);
});

test("a mismatched package version is rejected", () => {
  assert.throws(
    () => checkRelease({ release, manifest: { version: "0.2.0" }, changelog }),
    /does not match package.json/,
  );
});

test("a missing changelog section is rejected", () => {
  assert.throws(() => changelogSection(changelog, "0.3.0"), /no section for 0.3.0/);
});

test("an invalid version is rejected", () => {
  assert.throws(() => versionOf("v0.2.1", "release.json"), /invalid semantic version/);
});

test("release coverage names every version record file", () => {
  assert.deepEqual(missingVersionFiles(["release.json", "package.json"]), ["CHANGELOG.md"]);
  assert.deepEqual(missingVersionFiles(["release.json", "package.json", "CHANGELOG.md"]), []);
});
