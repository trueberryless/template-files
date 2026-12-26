import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { BOT_IDENTITY } from "./git.ts";
import { run } from "./shell.ts";
import { commitWeeklyChangeset } from "./weekly-changeset.ts";

let directory: string;

function git(...args: string[]) {
  return run("git", args, directory, BOT_IDENTITY);
}

function commitFile(path: string, content: string) {
  mkdirSync(dirname(join(directory, path)), { recursive: true });
  writeFileSync(join(directory, path), content);
  git("add", "--all");
  git("commit", "--message", `update ${path}`);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "weekly-changeset-test-"));
  git("init", "--initial-branch", "main");
  git("config", "commit.gpgsign", "false");
  commitFile(".changeset/README.md", "# Changesets\n");
  commitFile(".changeset/config.json", "{}\n");
  commitFile("templates/a.txt", "1\n");
  git("tag", "template-files@0.9.0");
  commitFile("templates/a.txt", "2\n");
  git("tag", "template-files@0.10.0");
});

afterEach(() => {
  rmSync(directory, { force: true, recursive: true });
});

describe("commitWeeklyChangeset", () => {
  test("commits a patch changeset that lists the changed paths", () => {
    commitFile("sync/index.ts", "\n");
    commitFile("templates/b.txt", "1\n");
    commitFile("README.md", "# Readme\n");

    expect(commitWeeklyChangeset(directory)).toBe(true);
    expect(git("show", "HEAD:.changeset/weekly-updates.md")).toBe(
      [
        "---",
        '"template-files": patch',
        "---",
        "",
        "Updates the following files:",
        "",
        "- `sync/index.ts`",
        "- `templates/b.txt`",
      ].join("\n")
    );
    expect(git("status", "--porcelain")).toBe("");
  });

  test("does nothing without a distributed change", () => {
    commitFile("README.md", "# Readme\n");

    expect(commitWeeklyChangeset(directory)).toBe(false);
  });

  test("does nothing when a changeset exists", () => {
    commitFile("templates/b.txt", "1\n");
    commitFile(".changeset/new-template.md", "\n");

    expect(commitWeeklyChangeset(directory)).toBe(false);
  });
});
