import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SCRIPTS = ["check", "lint", "test", "build"];
const TIMEOUT_MS = 10 * 60 * 1000;
const ENVIRONMENT_FAILURE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|UND_ERR|getaddrinfo|fetch failed|Could not resolve host|Bad credentials|401 Unauthorized|rate limit|\b[A-Z][A-Z_]*_(?:TOKEN|KEY|SECRET)\b/i;

export interface CheckFailure {
  command: string;
  /** An unreachable host or a missing token, which says nothing about the synced files. */
  isEnvironment: boolean;
  output: string;
}

export function isEnvironmentFailure(output: string) {
  return ENVIRONMENT_FAILURE.test(output);
}

/** Installs a repository and runs its check, lint, test and build scripts. */
export function checkRepository(directory: string) {
  const path = join(directory, "package.json");
  if (!existsSync(path)) return [];

  const { scripts = {} } = JSON.parse(readFileSync(path, "utf8")) as {
    scripts?: Record<string, string>;
  };
  const failures: CheckFailure[] = [];
  const runPnpm = (args: string[]) => {
    const result = spawnSync("pnpm", args, {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, CI: "true" },
      maxBuffer: 64 * 1024 * 1024,
      timeout: TIMEOUT_MS,
    });
    if (result.status === 0) return true;

    const output = [result.stdout, result.stderr, result.error?.message]
      .filter(Boolean)
      .join("\n")
      .trimEnd();

    failures.push({
      command: `pnpm ${args.join(" ")}`,
      isEnvironment: isEnvironmentFailure(output),
      output: output.split("\n").slice(-20).join("\n"),
    });
    return false;
  };

  // The sync installs with `--ignore-scripts`, which leaves the allowed dependency builds pending.
  if (
    runPnpm(["install", "--no-frozen-lockfile"]) &&
    runPnpm(["rebuild", "--pending"])
  ) {
    for (const script of SCRIPTS) {
      if (scripts[script]) runPnpm(["run", script]);
    }
  }

  return failures;
}
