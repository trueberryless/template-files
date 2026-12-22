import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { checkRepository } from "./check.ts";
import { type Repository, readConfig } from "./config.ts";
import { cloneRepository, getRepositoryUrl, stageChanges } from "./git.ts";
import { applySync } from "./repository.ts";
import { run } from "./shell.ts";
import { findDowngrades } from "./versions.ts";

const { values } = parseArgs({
  options: {
    "apply-dir": { type: "string" },
    check: { default: false, type: "boolean" },
  },
});

const repositoriesPath = process.env["REPOSITORIES_DIR"];
const applyPath = values["apply-dir"] && resolve(values["apply-dir"]);
const workspace = applyPath ?? mkdtempSync(join(tmpdir(), "sync-dry-"));
const repositories = readConfig(
  resolve(import.meta.dirname, "../repositories.json")
);
const totals = { downgrades: 0, environment: 0, errors: 0, failures: 0 };

mkdirSync(workspace, { recursive: true });

try {
  for (const repository of repositories) {
    try {
      dryRun(repository);
    } catch (error) {
      totals.errors++;
      console.info(
        `  error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
} finally {
  if (!applyPath) rmSync(workspace, { force: true, recursive: true });
}

console.info(
  `\n${repositories.length} repositories: ${totals.errors} error(s), ${totals.downgrades} downgrade(s)` +
    (values.check
      ? `, ${totals.failures} failed check(s), ${totals.environment} blocked by the environment`
      : "")
);

if (totals.errors + totals.downgrades + totals.failures > 0) {
  process.exitCode = 1;
}

function dryRun(repository: Repository) {
  console.info(`\n${repository.name}`);

  const directory = join(workspace, repository.name.replace("/", "-"));
  checkOut(repository, directory);

  const { warnings } = applySync(repository, directory);
  const changedFiles = stageChanges(directory);

  for (const warning of warnings) console.info(`  warning: ${warning}`);
  for (const file of changedFiles) console.info(`  ${file}`);
  if (changedFiles.length === 0) console.info("  no changes");

  for (const downgrade of getDowngrades(directory, changedFiles)) {
    totals.downgrades++;
    console.info(`  downgrade: ${downgrade}`);
  }

  if (!values.check) return;

  for (const failure of checkRepository(directory)) {
    totals[failure.isEnvironment ? "environment" : "failures"]++;
    console.info(
      `  ${failure.isEnvironment ? "blocked" : "failed"}: ${failure.command}\n${failure.output.replace(/^/gm, "    ")}`
    );
  }
}

/** Copies the default branch of a local clone, or clones the public repository when there is none. */
function checkOut({ branch, name }: Repository, directory: string) {
  if (existsSync(directory)) {
    throw new Error(`'${directory}' already exists.`);
  }

  const source = repositoriesPath && resolve(repositoriesPath, basename(name));

  if (!source || !existsSync(join(source, ".git"))) {
    cloneRepository(getRepositoryUrl(name), directory);
  } else {
    const commit = getBranchCommit(source, branch);

    run("git", [
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      source,
      directory,
    ]);
    run("git", ["checkout", "--quiet", "--detach", commit], directory);
  }

  run("git", ["checkout", "--quiet", "-B", "update-template-files"], directory);
  run("git", ["remote", "remove", "origin"], directory);
}

function getBranchCommit(source: string, branch: string) {
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd: source,
      encoding: "utf8",
    });

    if (result.status === 0) return result.stdout.trim();
  }

  throw new Error(`'${source}' has no branch '${branch}'.`);
}

function getDowngrades(directory: string, files: string[]) {
  return files.flatMap((file) => {
    const name = basename(file);
    if (name !== "package.json" && name !== ".node-version") return [];

    const before = spawnSync("git", ["show", `HEAD:${file}`], {
      cwd: directory,
      encoding: "utf8",
    });
    const path = join(directory, file);
    if (before.status !== 0 || !existsSync(path)) return [];

    const read = (content: string) =>
      name === "package.json"
        ? (JSON.parse(content) as Record<string, unknown>)
        : { packageManager: `node@${content.trim().replace(/^v/, "")}` };

    return findDowngrades(
      read(before.stdout),
      read(readFileSync(path, "utf8"))
    ).map((downgrade) =>
      name === "package.json"
        ? `${file} ${downgrade}`
        : downgrade.replace("packageManager", file)
    );
  });
}
