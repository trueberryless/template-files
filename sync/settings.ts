import { appendFileSync } from "node:fs";

import { run } from "./shell.ts";

const DEFAULT_OWNER = "trueberryless";

export function getOwner() {
  return process.env["OWNER"] || DEFAULT_OWNER;
}

/** Lists every repository of the owner that is neither archived nor a fork. */
export function listRepositories(owner: string): FleetRepository[] {
  return run("gh", [
    "repo",
    "list",
    owner,
    "--limit",
    "1000",
    "--no-archived",
    "--source",
    "--json",
    "defaultBranchRef,deleteBranchOnMerge,isPrivate,nameWithOwner",
    "--jq",
    ".[] | { defaultBranch: .defaultBranchRef.name, deleteBranchOnMerge, isPrivate, name: .nameWithOwner } | tojson",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FleetRepository)
    .filter(({ defaultBranch }) => defaultBranch)
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

export function getErrorMessage(error: unknown) {
  return error instanceof Error
    ? (error.message.split("\n")[0] as string)
    : String(error);
}

/** The logs and summaries of this repository are public, so reports never name a private repository. */
export function getPublicName({ isPrivate, name }: RepositoryVisibility) {
  return isPrivate ? "private repository" : name;
}

export function formatFailure(
  repository: RepositoryVisibility,
  error: unknown
) {
  const details = repository.isPrivate ? "" : `, ${getErrorMessage(error)}`;

  return `- **${getPublicName(repository)}**: failed${details}`;
}

/** Makes GitHub Actions hide the names of private repositories in the output of the commands that run. */
export function maskPrivateRepositories(repositories: RepositoryVisibility[]) {
  if (!process.env["GITHUB_ACTIONS"]) return;

  for (const { isPrivate, name } of repositories) {
    if (isPrivate) console.info(`::add-mask::${name}`);
  }
}

/** Prints a report and adds it to the job summary on GitHub Actions. */
export function writeReport(report: string) {
  console.info(report);

  const summaryPath = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryPath) appendFileSync(summaryPath, `${report}\n`);
}

export function syncSettings(
  repositories: FleetRepository[],
  dryRun: boolean
): SettingsResult {
  const outdated = repositories.filter(
    ({ deleteBranchOnMerge }) => !deleteBranchOnMerge
  );
  const lines = [
    `## ${dryRun ? "Planned setting changes" : "Setting changes"} for ${repositories.length} repositories`,
    "",
  ];
  let failed = false;

  for (const repository of outdated) {
    try {
      if (!dryRun) {
        run("gh", [
          "api",
          "-X",
          "PATCH",
          `repos/${repository.name}`,
          "--silent",
          "-F",
          "delete_branch_on_merge=true",
        ]);
      }

      lines.push(
        `- **${getPublicName(repository)}**: enable \`delete_branch_on_merge\``
      );
    } catch (error) {
      failed = true;
      lines.push(formatFailure(repository, error));
    }
  }

  if (outdated.length === 0) lines.push("Everything is up to date.");

  return { failed, report: lines.join("\n") };
}

if (import.meta.main) {
  const repositories = listRepositories(getOwner());
  maskPrivateRepositories(repositories);

  const { failed, report } = syncSettings(
    repositories,
    process.env["DRY_RUN"] === "true"
  );

  writeReport(report);
  if (failed) process.exitCode = 1;
}

export interface RepositoryVisibility {
  isPrivate: boolean;
  name: string;
}

export interface FleetRepository extends RepositoryVisibility {
  defaultBranch: string;
  deleteBranchOnMerge: boolean;
}

interface SettingsResult {
  failed: boolean;
  report: string;
}
