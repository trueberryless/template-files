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

  for (const { name } of outdated) {
    try {
      if (!dryRun) {
        run("gh", [
          "api",
          "-X",
          "PATCH",
          `repos/${name}`,
          "--silent",
          "-F",
          "delete_branch_on_merge=true",
        ]);
      }

      lines.push(`- **${name}**: enable \`delete_branch_on_merge\``);
    } catch (error) {
      failed = true;
      lines.push(`- **${name}**: failed, ${getErrorMessage(error)}`);
    }
  }

  if (outdated.length === 0) lines.push("Everything is up to date.");

  return { failed, report: lines.join("\n") };
}

if (import.meta.main) {
  const { failed, report } = syncSettings(
    listRepositories(getOwner()),
    process.env["DRY_RUN"] === "true"
  );

  writeReport(report);
  if (failed) process.exitCode = 1;
}

export interface FleetRepository {
  defaultBranch: string;
  deleteBranchOnMerge: boolean;
  isPrivate: boolean;
  name: string;
}

interface SettingsResult {
  failed: boolean;
  report: string;
}
