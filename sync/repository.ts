import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sortPackageJson from "sort-package-json";

import type { Repository } from "./config.ts";
import { type Format, createFormatter, detectFormatter } from "./formatter.ts";
import {
  cloneRepository,
  commitChanges,
  createBranch,
  diffTexts,
  forcePushBranch,
  getAuthentication,
  getHeadCommit,
  getRepositoryUrl,
  hasChangedFile,
  hasChanges,
  readFileAtCommit,
  stageChanges,
} from "./git.ts";
import {
  LOCK_FILE,
  type LockFile,
  createLockFile,
  parseLockFile,
  serializeLockFile,
} from "./lock.ts";
import { type SyncContext, applyOperation } from "./operations.ts";
import { getOperations } from "./presets.ts";
import { renderTemplate } from "./props.ts";
import {
  closePullRequest,
  ensureLabel,
  findOpenPullRequest,
  getBranchName,
  upsertPullRequest,
} from "./pull-request.ts";
import { run } from "./shell.ts";
import type { Operation, SyncSummary } from "./types.ts";

const ROOT_PATH = resolve(import.meta.dirname, "..");
const TEMPLATES_PATH = join(ROOT_PATH, "templates");

export function syncRepository(
  repository: Repository,
  token: string
): SyncSummary {
  const workspace = mkdtempSync(join(tmpdir(), "sync-"));
  const checkout = join(workspace, "target");
  const authentication = getAuthentication(token);

  try {
    cloneRepository(
      getRepositoryUrl(repository.name),
      checkout,
      authentication
    );
    createBranch(checkout, getBranchName());

    const { conflicts, warnings } = applySync(repository, checkout);
    for (const warning of warnings) console.warn(warning);

    const changedFiles = stageChanges(checkout).length;

    if (changedFiles === 0) {
      const open = findOpenPullRequest(repository.name, checkout);

      if (open) {
        closePullRequest(repository.name, open, checkout);
      }

      return {
        changedFiles,
        pullRequestUrl: undefined,
        repository: repository.name,
      };
    }

    ensureLabel(repository.name);

    const hash = commitChanges(checkout, "ci: update GitHub template files");

    forcePushBranch(checkout, getBranchName(), authentication);

    const pullRequestUrl = upsertPullRequest(
      repository.name,
      repository.branch,
      getChangelogEntry(hash),
      checkout,
      formatConflicts(conflicts)
    );

    return { changedFiles, pullRequestUrl, repository: repository.name };
  } finally {
    rmSync(workspace, { force: true, recursive: true });
  }
}

/** Applies every operation of a repository to its checkout, without committing or pushing anything. */
export function applySync(repository: Repository, checkout: string) {
  const operations = getOperations(repository);
  const context = createSyncContext(readLockFile(checkout));
  const warnings: string[] = [];
  const format = prepareFormatter(operations, context, checkout, (warning) =>
    warnings.push(warning)
  );
  if (format) context.format = format.format;

  try {
    const templateVersions = new Map<string, string>();
    const conflicts: string[] = [];

    for (const operation of operations) {
      const result = applyOperation(
        operation,
        TEMPLATES_PATH,
        checkout,
        context
      );

      if (result.keyConflicts && result.keyConflicts.length > 0) {
        conflicts.push(
          formatKeyConflicts(operation.target, result.keyConflicts)
        );
      }

      if (operation.type === "copy" && result.theirs !== undefined) {
        templateVersions.set(operation.target, result.theirs);

        if (result.merge?.type === "conflict") {
          const base = context.renderBase(operation.source, operation.props);
          conflicts.push(
            formatConflict(
              operation.target,
              diffTexts(
                base === undefined
                  ? result.merge.content
                  : (context.format?.(base, operation.target) ?? base),
                result.theirs,
                operation.target
              )
            )
          );
        }
      }
    }

    sortPackageJsonFiles(operations, checkout);

    if (hasChangedFile(checkout, "package.json")) {
      install(checkout);
    }

    if (context.format) {
      formatManifests(operations, checkout, context.format);
    }

    writeLockFile(checkout, operations, templateVersions, conflicts.length > 0);

    return { conflicts, warnings };
  } finally {
    format?.dispose();
  }
}

/**
 * Installs a synced copy of the repository, so files are formatted with the formatter, plugins and config the
 * repository has after the sync.
 */
function prepareFormatter(
  operations: Operation[],
  context: SyncContext,
  checkout: string,
  warn: (warning: string) => void
) {
  const directory = mkdtempSync(join(tmpdir(), "format-"));
  const dispose = () => rmSync(directory, { force: true, recursive: true });

  try {
    cpSync(checkout, directory, { recursive: true, verbatimSymlinks: true });

    for (const operation of operations) {
      applyOperation(operation, TEMPLATES_PATH, directory, context);
    }

    const formatter = detectFormatter(directory);

    if (formatter) {
      install(directory);

      return {
        dispose,
        format: createFormatter(directory, formatter, warn),
      };
    }
  } catch (error) {
    warn(
      `Files are not formatted: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  dispose();
  return undefined;
}

function install(directory: string) {
  run(
    "pnpm",
    ["install", "--no-frozen-lockfile", "--ignore-scripts"],
    directory
  );
}

/** Sorting `package.json` files and installing rewrite manifests after they were formatted. */
function formatManifests(
  operations: Operation[],
  checkout: string,
  format: Format
) {
  const targets = new Set(
    operations
      .map(({ target }) => target)
      .filter((target) => /(package\.json|pnpm-workspace\.yaml)$/.test(target))
  );

  for (const target of targets) {
    if (run("git", ["status", "--porcelain", "--", target], checkout) === "") {
      continue;
    }

    const path = join(checkout, target);
    writeFileSync(path, format(readFileSync(path, "utf8"), target));
  }
}

function sortPackageJsonFiles(operations: Operation[], checkout: string) {
  const targets = new Set(
    operations
      .filter(({ target }) => target.endsWith("package.json"))
      .map(({ target }) => target)
  );

  for (const target of targets) {
    const path = join(checkout, target);
    writeFileSync(path, sortPackageJson(readFileSync(path, "utf8")));
  }
}

export function writeSummary(summary: SyncSummary, directory: string) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, `${summary.repository.replace("/", "-")}.json`),
    JSON.stringify(summary)
  );
}

function readLockFile(checkout: string) {
  const path = join(checkout, LOCK_FILE);

  return existsSync(path)
    ? parseLockFile(readFileSync(path, "utf8"))
    : undefined;
}

function createSyncContext(lockFile: LockFile | undefined): SyncContext {
  return {
    baseHashes: lockFile?.files ?? {},
    renderBase: (source, props) => {
      if (!lockFile) return undefined;

      const template = readFileAtCommit(
        ROOT_PATH,
        lockFile.commit,
        `templates/${source}`
      );
      if (template === undefined) return undefined;

      try {
        return renderTemplate(template, props);
      } catch {
        // An older template can use a placeholder the repository has no value for anymore.
        return undefined;
      }
    },
  };
}

/**
 * Records what the template side of every synced file looked like, so the next sync can tell a change made in the
 * repository apart from an outdated file. It is only rewritten together with other changes or kept template changes,
 * so a new template-files commit alone opens no pull requests.
 */
function writeLockFile(
  checkout: string,
  operations: Operation[],
  templateVersions: Map<string, string>,
  force: boolean
) {
  const path = join(checkout, LOCK_FILE);
  if (existsSync(path) && !hasChanges(checkout) && !force) return;

  const files: [string, string][] = [];

  for (const operation of operations) {
    const target = join(checkout, operation.target);
    if (operation.type === "delete") continue;

    const templateVersion = templateVersions.get(operation.target);

    if (templateVersion !== undefined) {
      files.push([operation.target, templateVersion]);
    } else if (existsSync(target)) {
      files.push([operation.target, readFileSync(target, "utf8")]);
    }
  }

  const commit = process.env["GITHUB_SHA"] ?? getHeadCommit(ROOT_PATH);

  mkdirSync(join(checkout, ".github"), { recursive: true });
  writeFileSync(path, serializeLockFile(createLockFile(commit, files)));
}

function formatKeyConflicts(target: string, paths: string[]) {
  const keys = paths.map((path) => `\`${path}\``).join(", ");

  return `- \`${target}\`: kept this repository's value for ${keys}, which the template changed too.`;
}

function formatConflict(target: string, diff: string) {
  return [
    `<details><summary><code>${target}</code></summary>`,
    "",
    "```diff",
    diff,
    "```",
    "",
    "</details>",
  ].join("\n");
}

function formatConflicts(conflicts: string[]) {
  if (conflicts.length === 0) return undefined;

  return [
    "### Not applied",
    "",
    "These files were changed in this repository and in the template, so the sync kept this repository's version. The template changes are below if you want to apply them by hand.",
    "",
    ...conflicts,
  ].join("\n");
}

function getChangelogEntry(hash: string) {
  const repository =
    process.env["GITHUB_REPOSITORY"] ?? "trueberryless/template-files";

  return `- ci: update GitHub template files - ([${hash}](https://github.com/${repository}/commit/${process.env["GITHUB_SHA"] ?? hash}))`;
}
