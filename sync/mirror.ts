import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { getAuthentication, getRepositoryUrl } from "./git.ts";
import {
  type FleetRepository,
  getErrorMessage,
  getOwner,
  listRepositories,
} from "./settings.ts";
import { run } from "./shell.ts";

const TANGLED_HANDLE = "felixs.dev";
const ROOT_PATH = resolve(import.meta.dirname, "..");

export function selectMirrorRepositories(
  repositories: FleetRepository[],
  config: MirrorConfig
) {
  const excluded = new Set([
    ...config.excluded,
    ...config.repositories
      .filter(({ mirror }) => mirror === false)
      .map(({ name }) => name),
  ]);

  return repositories.filter(
    ({ isPrivate, name }) => !isPrivate && !excluded.has(name)
  );
}

export function readMirrorConfig(): MirrorConfig {
  const readJson = (path: string) =>
    JSON.parse(readFileSync(join(ROOT_PATH, path), "utf8")) as unknown;
  const { repositories } = readJson("repositories.json") as Pick<
    MirrorConfig,
    "repositories"
  >;

  return {
    excluded: readJson(".github/mirror-exclude.json") as string[],
    repositories,
  };
}

/** Only the default branch and the tags are mirrored, so pull request refs and work in progress stay on GitHub. */
export function getMirrorRefspecs(defaultBranch: string) {
  return [
    `+refs/heads/${defaultBranch}:refs/heads/${defaultBranch}`,
    "+refs/tags/*:refs/tags/*",
  ];
}

/** Reads the commit of a branch on Tangled over HTTPS, which needs no key. */
export function readTangledBranch(
  repository: string,
  branch: string
): TangledBranch {
  const result = spawnSync(
    "git",
    [
      "ls-remote",
      `https://tangled.org/${getTangledName(repository)}`,
      `refs/heads/${branch}`,
    ],
    { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }
  );

  if (result.status === 0) {
    return { commit: result.stdout.split("\t")[0] || undefined, exists: true };
  }
  if (/not found/i.test(result.stderr)) {
    return { commit: undefined, exists: false };
  }

  throw new Error(
    `Tangled could not be read: ${result.stderr.trim() || result.error?.message}`
  );
}

export function mirrorRepository(
  repository: string,
  branch: string,
  token: string
) {
  const tangledName = getTangledName(repository);

  if (!readTangledBranch(repository, branch).exists) {
    throw new Error(
      `The repository '${tangledName}' does not exist on Tangled.`
    );
  }

  const workspace = mkdtempSync(join(tmpdir(), "mirror-"));

  try {
    run(
      "git",
      ["clone", "--mirror", getRepositoryUrl(repository), workspace],
      undefined,
      getAuthentication(token)
    );
    run(
      "git",
      ["push", `git@tangled.org:${tangledName}`, ...getMirrorRefspecs(branch)],
      workspace
    );
  } finally {
    rmSync(workspace, { force: true, recursive: true });
  }
}

function getTangledName(repository: string) {
  return `${TANGLED_HANDLE}/${repository.split("/")[1]}`;
}

function requireEnvironment(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`The environment variable ${name} is required.`);

  return value;
}

if (import.meta.main) {
  if (process.argv[2] === "list") {
    const repositories = selectMirrorRepositories(
      listRepositories(getOwner()),
      readMirrorConfig()
    ).filter(
      ({ defaultBranch, name }) => readTangledBranch(name, defaultBranch).exists
    );

    console.info(
      JSON.stringify(
        repositories.map(({ defaultBranch, name }) => ({
          branch: defaultBranch,
          name: name.split("/")[1],
          repository: name,
        }))
      )
    );
  } else {
    try {
      mirrorRepository(
        requireEnvironment("REPOSITORY"),
        requireEnvironment("BRANCH"),
        requireEnvironment("GH_TOKEN")
      );
    } catch (error) {
      console.error(`::error::${getErrorMessage(error)}`);
      process.exitCode = 1;
    }
  }
}

export interface MirrorConfig {
  excluded: string[];
  repositories: { mirror?: boolean; name: string }[];
}

interface TangledBranch {
  commit: string | undefined;
  exists: boolean;
}
