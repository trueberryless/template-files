import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { commitChanges, getAuthentication, stageChanges } from "./git.ts";
import { run } from "./shell.ts";

const CHANGESET_DIRECTORY = ".changeset";
const CHANGESET_PATH = `${CHANGESET_DIRECTORY}/weekly-updates.md`;
const NON_CHANGESETS = new Set(["README.md", "config.json"]);
const RELEASED_PATHS = [
  "templates",
  "sync",
  "repositories.json",
  "package.json",
];

/** Lists the distributed files that changed since the latest release. */
export function getUnreleasedPaths(directory: string) {
  const tag = run(
    "git",
    ["describe", "--tags", "--abbrev=0", "--match", "template-files@*"],
    directory
  );

  return run(
    "git",
    ["diff", "--name-only", tag, "HEAD", "--", ...RELEASED_PATHS],
    directory
  )
    .split("\n")
    .filter(Boolean);
}

export function hasChangeset(directory: string) {
  return readdirSync(join(directory, CHANGESET_DIRECTORY)).some(
    (name) => !NON_CHANGESETS.has(name)
  );
}

export function renderChangeset(paths: string[]) {
  return [
    "---",
    '"template-files": patch',
    "---",
    "",
    "Updates the following files:",
    "",
    ...paths.map((path) => `- \`${path}\``),
    "",
  ].join("\n");
}

/** Commits a patch changeset for unreleased changes that came without one, and returns whether it did. */
export function commitWeeklyChangeset(directory: string) {
  if (hasChangeset(directory)) return false;

  const paths = getUnreleasedPaths(directory);
  if (paths.length === 0) return false;

  writeFileSync(join(directory, CHANGESET_PATH), renderChangeset(paths));
  stageChanges(directory);
  commitChanges(directory, "chore: add weekly changeset");

  return true;
}

if (import.meta.main) {
  const token = process.env["GH_TOKEN"];
  if (!token) throw new Error("GH_TOKEN is not set");

  if (commitWeeklyChangeset(process.cwd())) {
    run(
      "git",
      ["push", "origin", "HEAD:main"],
      undefined,
      getAuthentication(token)
    );
    console.log("Added a changeset for the unreleased changes.");
  } else {
    console.log("Nothing to release, or a changeset already exists.");
  }
}
