import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { BOT_IDENTITY } from "./git.ts";
import { isReleaseCommit } from "./release.ts";
import { run } from "./shell.ts";

let directory: string;

function commit(packageJson: object, message = "ci: release") {
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(packageJson)}\n`
  );
  run("git", ["add", "--all"], directory);
  run(
    "git",
    ["commit", "--allow-empty", "--message", message],
    directory,
    BOT_IDENTITY
  );
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "release-test-"));
  run("git", ["init", "--initial-branch", "main"], directory);
  run("git", ["config", "commit.gpgsign", "false"], directory);
});

afterEach(() => {
  rmSync(directory, { force: true, recursive: true });
});

describe("isReleaseCommit", () => {
  test("detects a changed version whatever the commit message says", () => {
    commit({ version: "1.0.0" });
    commit({ version: "1.1.0" }, "chore: unrelated");

    expect(isReleaseCommit(directory)).toBe(true);
  });

  test("ignores a commit that keeps the version", () => {
    commit({ version: "1.0.0" });
    commit({ dependencies: { yaml: "^2.0.0" }, version: "1.0.0" });

    expect(isReleaseCommit(directory)).toBe(false);
  });

  test("ignores a version change before the latest commit", () => {
    commit({ version: "1.0.0" });
    commit({ version: "1.1.0" });
    commit({ version: "1.1.0" });

    expect(isReleaseCommit(directory)).toBe(false);
  });

  test("ignores the first commit", () => {
    commit({ version: "1.0.0" });

    expect(isReleaseCommit(directory)).toBe(false);
  });
});
