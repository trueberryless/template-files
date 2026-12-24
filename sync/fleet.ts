import { resolve } from "node:path";
import semver from "semver";

import { type Repository, readConfig } from "./config.ts";
import { getAuthentication, getRepositoryUrl } from "./git.ts";
import { LOCK_FILE, parseLockFile } from "./lock.ts";
import {
  readMirrorConfig,
  readTangledBranch,
  selectMirrorRepositories,
} from "./mirror.ts";
import {
  STALE_BRANCH_DAYS,
  fetchBranches,
  getAgeInDays,
  isStaleBranch,
} from "./prune.ts";
import {
  type FleetRepository,
  getErrorMessage,
  getOwner,
  listRepositories,
  writeReport,
} from "./settings.ts";
import { run } from "./shell.ts";

const ISSUE_TITLE = "Fleet report";
const MAX_BODY_LENGTH = 65_000;
const OLD_PULL_REQUEST_DAYS = 14;
const PENDING_RELEASE_DAYS = 7;
const ROOT_PATH = resolve(import.meta.dirname, "..");
const FAILED_CONCLUSIONS = new Set(["failure", "startup_failure", "timed_out"]);
const FILE_QUERY = `
query ($owner: String!, $name: String!, $expression: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $expression) { ... on Blob { text } }
  }
}`;

export function formatFleetReport(report: FleetReport) {
  const { archived, commit, date, privateCount } = report;
  const repositories = report.repositories.toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
  const releases = repositories.flatMap(({ name, pullRequests }) =>
    pullRequests
      .filter(
        ({ age, branch }) =>
          branch.startsWith("changeset-release/") && age > PENDING_RELEASE_DAYS
      )
      .map((pullRequest) => [
        name,
        formatPullRequest(pullRequest),
        `${pullRequest.age}d`,
      ])
  );

  return [
    `Checked ${repositories.length} repositories on ${date} against template-files \`${shorten(commit)}\`.${privateCount > 0 ? ` ${privateCount} private repositories are left out.` : ""}`,
    "",
    ...formatSection(
      "Open pull requests",
      ["Repository", "Author", "Pull requests"],
      repositories.flatMap(formatAuthors)
    ),
    ...formatSection(
      "Failing CI on the default branch",
      ["Repository", "Workflow", "Failed"],
      repositories.flatMap(({ failingWorkflows, name }) =>
        failingWorkflows
          .toSorted((a, b) => a.name.localeCompare(b.name))
          .map((workflow) => [
            name,
            `[${escapeCell(workflow.name)}](${workflow.url})`,
            `${workflow.age}d ago`,
          ])
      )
    ),
    ...formatSection(
      `Release pull requests pending for more than ${PENDING_RELEASE_DAYS} days`,
      ["Repository", "Pull request", "Age"],
      releases
    ),
    ...formatSection(
      `Unmerged branches older than ${STALE_BRANCH_DAYS} days`,
      ["Repository", "Branch", "Age"],
      repositories.flatMap(({ name, staleBranches }) =>
        staleBranches
          .toSorted((a, b) => a.name.localeCompare(b.name))
          .map((branch) => [
            name,
            `\`${escapeCell(branch.name)}\``,
            `${branch.age}d`,
          ])
      )
    ),
    ...formatSection(
      "Outdated template files",
      ["Repository", "Last sync", "Behind"],
      repositories.flatMap(({ lock, name }) =>
        !lock || lock.behind === 0 ? [] : [[name, ...formatLock(lock)]]
      )
    ),
    ...formatSection(
      "Tangled mirrors that lag behind",
      ["Repository", "GitHub", "Tangled"],
      repositories.flatMap(({ name, tangled }) =>
        !tangled || tangled.github === tangled.tangled
          ? []
          : [
              [
                name,
                `\`${shorten(tangled.github)}\``,
                tangled.tangled ? `\`${shorten(tangled.tangled)}\`` : "missing",
              ],
            ]
      )
    ),
    ...formatSection(
      "Versions that differ from npm",
      ["Package", "Repository version", "npm"],
      repositories.flatMap(({ npm }) =>
        !npm || npm.latest === npm.version
          ? []
          : [[`\`${npm.name}\``, npm.version, npm.latest ?? "not published"]]
      )
    ),
    ...formatSection(
      "Archived repositories in `repositories.json`",
      ["Repository"],
      archived.toSorted((a, b) => a.localeCompare(b)).map((name) => [name])
    ),
    ...formatSection(
      "Failed checks",
      ["Repository", "Check", "Error"],
      repositories.flatMap(({ errors, name }) =>
        errors.map(({ check, message }) => [name, check, escapeCell(message)])
      )
    ),
  ]
    .join("\n")
    .trimEnd();
}

/** Shortens a report to what fits into an issue, without cutting a line in half. */
export function truncateBody(body: string) {
  if (body.length <= MAX_BODY_LENGTH) return body;

  const end = body.lastIndexOf("\n", MAX_BODY_LENGTH);

  return `${body.slice(0, end)}\n\nThe rest is in the job summary of the workflow run.`;
}

/** Keeps the latest finished run of every workflow, from runs sorted newest first. */
export function selectFailingWorkflows(runs: WorkflowRun[], now: Date) {
  const latest = new Map<string, WorkflowRun>();

  for (const workflowRun of runs) {
    const { event, status, workflowName } = workflowRun;
    if (status !== "completed" || event.startsWith("pull_request")) continue;
    if (!latest.has(workflowName)) latest.set(workflowName, workflowRun);
  }

  return [...latest.values()]
    .filter(({ conclusion }) => FAILED_CONCLUSIONS.has(conclusion))
    .map(({ createdAt, url, workflowName }) => ({
      age: getAgeInDays(createdAt, now),
      name: workflowName,
      url,
    }));
}

export function inspectRepository(
  repository: FleetRepository,
  { entry, isMirrored, now, token }: InspectOptions
): RepositoryReport {
  const { defaultBranch, name } = repository;
  const errors: RepositoryReport["errors"] = [];

  function check<Result>(label: string, inspect: () => Result) {
    try {
      return inspect();
    } catch (error) {
      errors.push({ check: label, message: getErrorMessage(error) });
      return undefined;
    }
  }

  return {
    errors,
    failingWorkflows:
      check("CI", () => fetchFailingWorkflows(name, defaultBranch, now)) ?? [],
    lock: entry && check("Template files", () => readLock(name)),
    name,
    npm: entry && check("npm", () => comparePackage(entry)),
    pullRequests:
      check("Pull requests", () => fetchPullRequests(name, now)) ?? [],
    staleBranches:
      check("Branches", () => fetchStaleBranches(repository, now)) ?? [],
    tangled: isMirrored
      ? check("Tangled", () => compareTangled(name, defaultBranch, token))
      : undefined,
  };
}

/** Edits the oldest report issue, and only creates one when there has never been any. */
export function upsertIssue(
  repository: string,
  body: string,
  env: NodeJS.ProcessEnv
) {
  const issues = JSON.parse(
    run(
      "gh",
      [
        "issue",
        "list",
        "--repo",
        repository,
        "--state",
        "all",
        "--limit",
        "1000",
        "--json",
        "author,number,title",
      ],
      undefined,
      env
    )
  ) as Issue[];
  const [owner] = repository.split("/");
  const [existing] = issues
    .filter(
      ({ author, title }) =>
        title === ISSUE_TITLE && (author.is_bot || author.login === owner)
    )
    .toSorted((a, b) => a.number - b.number);
  const target = existing
    ? ["edit", String(existing.number)]
    : ["create", "--title", ISSUE_TITLE];

  run(
    "gh",
    ["issue", ...target, "--repo", repository, "--body", body],
    undefined,
    env
  );
}

function formatAuthors({ name, pullRequests }: RepositoryReport) {
  const authors = Map.groupBy(pullRequests, ({ author }) => author);

  return [...authors]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([author, authored]) => [
      name,
      author,
      authored
        .toSorted((a, b) => a.number - b.number)
        .map(
          (pullRequest) =>
            `${formatPullRequest(pullRequest)} ${pullRequest.age}d${pullRequest.age > OLD_PULL_REQUEST_DAYS ? " ⚠️" : ""}`
        )
        .join(", "),
    ]);
}

function formatPullRequest({ number, url }: OpenPullRequest) {
  return `[#${number}](${url})`;
}

function formatLock({ behind, commit }: LockState) {
  if (!commit) return ["never", ""];

  return [
    `\`${shorten(commit)}\``,
    behind === undefined ? "unknown commit" : `${behind} template commit(s)`,
  ];
}

function formatSection(title: string, headers: string[], rows: string[][]) {
  const formatRow = (cells: string[]) => `| ${cells.join(" | ")} |`;

  return [
    `### ${title}`,
    "",
    ...(rows.length === 0
      ? ["None."]
      : [
          formatRow(headers),
          formatRow(headers.map(() => "---")),
          ...rows.map(formatRow),
        ]),
    "",
  ];
}

function shorten(commit: string) {
  return commit.slice(0, 7);
}

function escapeCell(text: string) {
  return text.replaceAll("|", "\\|").replaceAll("`", "'");
}

function fetchPullRequests(repository: string, now: Date): OpenPullRequest[] {
  const pullRequests = JSON.parse(
    run("gh", [
      "pr",
      "list",
      "--repo",
      repository,
      "--state",
      "open",
      "--limit",
      "1000",
      "--json",
      "author,createdAt,headRefName,number,url",
    ])
  ) as {
    author: { login: string };
    createdAt: string;
    headRefName: string;
    number: number;
    url: string;
  }[];

  return pullRequests.map(
    ({ author, createdAt, headRefName, number, url }) => ({
      age: getAgeInDays(createdAt, now),
      author: author.login,
      branch: headRefName,
      number,
      url,
    })
  );
}

function fetchFailingWorkflows(repository: string, branch: string, now: Date) {
  const runs = JSON.parse(
    run("gh", [
      "run",
      "list",
      "--repo",
      repository,
      "--branch",
      branch,
      "--limit",
      "200",
      "--json",
      "conclusion,createdAt,event,status,url,workflowName",
    ])
  ) as WorkflowRun[];
  const failing = selectFailingWorkflows(runs, now);
  if (failing.length === 0) return failing;

  // Runs of deleted workflows stay in the list, and `gh` prints nothing when no workflow is left.
  const active = JSON.parse(
    run("gh", ["workflow", "list", "--repo", repository, "--json", "name"]) ||
      "[]"
  ) as { name: string }[];

  return failing.filter((workflow) =>
    active.some(({ name }) => name === workflow.name)
  );
}

function fetchStaleBranches(repository: FleetRepository, now: Date) {
  return fetchBranches(repository)
    .filter(
      (branch) =>
        branch.name !== repository.defaultBranch &&
        branch.unmergedCommits !== 0 &&
        isStaleBranch(branch, now) &&
        !branch.pullRequests.some(
          ({ headCommit, state }) =>
            state === "MERGED" && headCommit === branch.commit
        )
    )
    .map(({ committedDate, name }) => ({
      age: getAgeInDays(committedDate, now),
      name,
    }));
}

function readLock(repository: string): LockState {
  const text = fetchFile(repository, LOCK_FILE);
  const commit = text && parseLockFile(text)?.commit;

  return commit
    ? { behind: countTemplateCommits(commit), commit }
    : { behind: undefined, commit: undefined };
}

function countTemplateCommits(commit: string) {
  try {
    return Number(
      run(
        "git",
        ["rev-list", "--count", `${commit}..HEAD`, "--", "templates"],
        ROOT_PATH
      )
    );
  } catch {
    return undefined;
  }
}

function compareTangled(repository: string, branch: string, token: string) {
  const { commit, exists } = readTangledBranch(repository, branch);
  if (!exists) return undefined;

  const github = run(
    "git",
    ["ls-remote", getRepositoryUrl(repository), `refs/heads/${branch}`],
    undefined,
    getAuthentication(token)
  ).split("\t")[0] as string;

  return { github, tangled: commit };
}

function comparePackage(entry: Repository) {
  const path = getManifestPath(entry);
  const manifest = path && fetchFile(entry.name, path);
  if (!manifest) return;

  const {
    name,
    private: isPrivate,
    version,
  } = JSON.parse(manifest) as {
    name: string;
    private?: boolean;
    version?: string;
  };
  if (isPrivate || !version) return;

  return { latest: fetchLatestVersion(name), name, version };
}

/** Only plugins and entries with an explicit package name are published to npm. */
function getManifestPath({ name, package: packageName, preset }: Repository) {
  if (preset === "plugin") {
    return `packages/${(packageName ?? name).split("/").at(-1)}/package.json`;
  }

  return packageName ? "package.json" : undefined;
}

function fetchLatestVersion(name: string) {
  const versions = JSON.parse(
    run("npm", ["view", name, "dist-tags", "--json"])
  ) as { latest?: string };

  return semver.valid(versions.latest) ?? undefined;
}

function fetchFile(repository: string, path: string) {
  const [owner, name] = repository.split("/");

  return run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${FILE_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-f",
    `expression=HEAD:${path}`,
    "--jq",
    '.data.repository.object.text // ""',
  ]);
}

function listArchivedRepositories(owner: string) {
  return run("gh", [
    "repo",
    "list",
    owner,
    "--limit",
    "1000",
    "--archived",
    "--json",
    "nameWithOwner",
    "--jq",
    ".[].nameWithOwner",
  ])
    .split("\n")
    .filter(Boolean);
}

function createFleetReport(now: Date): FleetReport {
  const owner = getOwner();
  const token = process.env["GH_TOKEN"] ?? "";
  const config = readConfig(resolve(ROOT_PATH, "repositories.json"));
  const fleet = listRepositories(owner);
  // The issue is public.
  const repositories = fleet.filter(({ isPrivate }) => !isPrivate);
  const mirrored = new Set(
    selectMirrorRepositories(repositories, readMirrorConfig()).map(
      ({ name }) => name
    )
  );
  const archived = new Set(listArchivedRepositories(owner));

  return {
    archived: config
      .map(({ name }) => name)
      .filter((name) => archived.has(name)),
    commit: run("git", ["rev-parse", "HEAD"], ROOT_PATH),
    date: now.toISOString().slice(0, 10),
    privateCount: fleet.length - repositories.length,
    repositories: repositories.map((repository) =>
      inspectRepository(repository, {
        entry: config.find(({ name }) => name === repository.name),
        isMirrored: mirrored.has(repository.name),
        now,
        token,
      })
    ),
  };
}

if (import.meta.main) {
  try {
    const report = formatFleetReport(createFleetReport(new Date()));
    writeReport(`## ${ISSUE_TITLE}\n\n${report}`);

    const repository = process.env["GITHUB_REPOSITORY"];
    const issueToken = process.env["ISSUE_TOKEN"];

    if (repository && issueToken) {
      upsertIssue(repository, truncateBody(report), { GH_TOKEN: issueToken });
    }
  } catch (error) {
    console.error(`::error::The report failed: ${getErrorMessage(error)}`);
  }
}

export interface FleetReport {
  archived: string[];
  commit: string;
  date: string;
  privateCount: number;
  repositories: RepositoryReport[];
}

export interface RepositoryReport {
  errors: { check: string; message: string }[];
  failingWorkflows: { age: number; name: string; url: string }[];
  lock: LockState | undefined;
  name: string;
  npm:
    | { latest: string | undefined; name: string; version: string }
    | undefined;
  pullRequests: OpenPullRequest[];
  staleBranches: { age: number; name: string }[];
  tangled: { github: string; tangled: string | undefined } | undefined;
}

export interface WorkflowRun {
  conclusion: string;
  createdAt: string;
  event: string;
  status: string;
  url: string;
  workflowName: string;
}

interface InspectOptions {
  entry: Repository | undefined;
  isMirrored: boolean;
  now: Date;
  token: string;
}

interface Issue {
  author: { is_bot: boolean; login: string };
  number: number;
  title: string;
}

interface LockState {
  behind: number | undefined;
  commit: string | undefined;
}

interface OpenPullRequest {
  age: number;
  author: string;
  branch: string;
  number: number;
  url: string;
}
