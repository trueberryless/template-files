import {
  type FleetRepository,
  formatFailure,
  getOwner,
  getPublicName,
  listRepositories,
  maskPrivateRepositories,
  writeReport,
} from "./settings.ts";
import { run } from "./shell.ts";

export const STALE_BRANCH_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTOMATED_BRANCH_RE =
  /^(renovate\/.*|update-template-files|changeset-release\/.*)$/;
const BRANCHES_QUERY = `
query ($owner: String!, $name: String!, $defaultBranch: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/heads/", first: 50, after: $endCursor) {
      nodes {
        name
        target { oid ... on Commit { committedDate } }
        compare(headRef: $defaultBranch) { behindBy }
        associatedPullRequests(first: 50) { nodes { headRefOid state } }
      }
      pageInfo { endCursor hasNextPage }
    }
  }
}`;

export function getAgeInDays(date: string, now: Date) {
  return Math.floor((now.getTime() - Date.parse(date)) / DAY_MS);
}

/** Whether a branch is older than the limit and not managed by a bot. */
export function isStaleBranch(branch: Branch, now: Date) {
  return (
    !AUTOMATED_BRANCH_RE.test(branch.name) &&
    getAgeInDays(branch.committedDate, now) > STALE_BRANCH_DAYS
  );
}

/**
 * Selects the stale branches that are merged into the default branch or whose pull request is closed. A pull request
 * only counts when it was closed at the branch's current commit, so later commits are never lost.
 */
export function selectPrunableBranches(
  branches: Branch[],
  { defaultBranch, now, openBaseBranches }: PruneContext
) {
  return branches.filter(
    (branch) =>
      branch.name !== defaultBranch &&
      !openBaseBranches.includes(branch.name) &&
      isStaleBranch(branch, now) &&
      !branch.pullRequests.some(({ state }) => state === "OPEN") &&
      (branch.unmergedCommits === 0 ||
        branch.pullRequests.some(
          ({ headCommit }) => headCommit === branch.commit
        ))
  );
}

export function fetchBranches({
  defaultBranch,
  name,
}: FleetRepository): Branch[] {
  const [owner, repositoryName] = name.split("/");

  return run("gh", [
    "api",
    "graphql",
    "--paginate",
    "-f",
    `query=${BRANCHES_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${repositoryName}`,
    "-f",
    `defaultBranch=${defaultBranch}`,
    "--jq",
    ".data.repository.refs.nodes[] | { commit: .target.oid, committedDate: .target.committedDate, name, pullRequests: [.associatedPullRequests.nodes[] | { headCommit: .headRefOid, state }], unmergedCommits: .compare.behindBy } | tojson",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Branch);
}

export function pruneBranches(
  repositories: FleetRepository[],
  { dryRun, now }: PruneOptions
): PruneResult {
  const lines: string[] = [];
  let count = 0;
  let failed = false;

  for (const repository of repositories) {
    const { defaultBranch, isPrivate, name } = repository;
    const pruned: string[] = [];
    let failedCount = 0;

    try {
      const branches = selectPrunableBranches(fetchBranches(repository), {
        defaultBranch,
        now,
        openBaseBranches: fetchOpenBaseBranches(name),
      });

      for (const branch of branches) {
        try {
          if (!dryRun) deleteBranch(name, branch.name);
          pruned.push(`\`${branch.name}\``);
        } catch {
          failedCount++;
        }
      }
    } catch (error) {
      failed = true;
      lines.push(formatFailure(repository, error));
    }

    if (failedCount > 0) {
      failed = true;
      lines.push(
        `- **${getPublicName(repository)}**: ${failedCount} could not be deleted`
      );
    }

    if (pruned.length === 0) continue;

    count += pruned.length;
    lines.push(
      `- **${getPublicName(repository)}**: ${isPrivate ? `${pruned.length} stale` : pruned.join(", ")}`
    );
  }

  return {
    failed,
    report: [
      `## ${dryRun ? "Branches that would be deleted" : "Deleted branches"}: ${count}`,
      "",
      ...lines,
    ].join("\n"),
  };
}

function fetchOpenBaseBranches(repository: string) {
  return run("gh", [
    "pr",
    "list",
    "--repo",
    repository,
    "--state",
    "open",
    "--limit",
    "1000",
    "--json",
    "baseRefName",
    "--jq",
    ".[].baseRefName",
  ])
    .split("\n")
    .filter(Boolean);
}

function deleteBranch(repository: string, branch: string) {
  const path = branch.split("/").map(encodeURIComponent).join("/");

  run("gh", [
    "api",
    "-X",
    "DELETE",
    `repos/${repository}/git/refs/heads/${path}`,
    "--silent",
  ]);
}

if (import.meta.main) {
  const repositories = listRepositories(getOwner());
  maskPrivateRepositories(repositories);

  const { failed, report } = pruneBranches(repositories, {
    dryRun: process.env["DRY_RUN"] !== "false",
    now: new Date(),
  });

  writeReport(report);
  if (failed) process.exitCode = 1;
}

export interface Branch {
  commit: string;
  committedDate: string;
  name: string;
  pullRequests: {
    headCommit: string;
    state: "CLOSED" | "MERGED" | "OPEN";
  }[];
  unmergedCommits: number | null;
}

interface PruneContext {
  defaultBranch: string;
  now: Date;
  openBaseBranches: string[];
}

interface PruneOptions {
  dryRun: boolean;
  now: Date;
}

interface PruneResult {
  failed: boolean;
  report: string;
}
