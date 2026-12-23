import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const OXFMT_CONFIGS = [".oxfmtrc.json", ".oxfmtrc.jsonc", "oxfmt.config.ts"];
const UNSUPPORTED = /No parser could be inferred|Unsupported file type/i;

export type Formatter = "oxfmt" | "prettier" | "vp";
export type Format = (content: string, target: string) => string;

/** Picks the formatter a repository uses from its config and dev dependencies. */
export function detectFormatter(root: string): Formatter | undefined {
  const path = join(root, "package.json");
  if (!existsSync(path)) return;

  const { dependencies, devDependencies } = JSON.parse(
    readFileSync(path, "utf8")
  ) as Record<string, Record<string, string> | undefined>;
  const installed = { ...dependencies, ...devDependencies };
  if (installed["vite-plus"]) return "vp";

  const hasOxfmtConfig = OXFMT_CONFIGS.some((name) =>
    existsSync(join(root, name))
  );

  if (installed["oxfmt"] && (hasOxfmtConfig || !installed["prettier"])) {
    return "oxfmt";
  }

  return installed["prettier"] ? "prettier" : undefined;
}

/** Formats a file's content as the installed repository at `root` would at that path. */
export function createFormatter(
  root: string,
  formatter: Formatter,
  warn: (message: string) => void
): Format {
  const bin = join(root, "node_modules/.bin", formatter);
  const command = formatter === "vp" ? ["fmt"] : [];
  // The formatter loads the repository's plugins, which have no use for the token.
  const env = { ...process.env, GH_TOKEN: undefined, GITHUB_TOKEN: undefined };

  return (content, target) => {
    const result = spawnSync(bin, [...command, `--stdin-filepath=${target}`], {
      cwd: root,
      encoding: "utf8",
      env,
      input: content,
    });

    if (result.status === 0) return result.stdout;

    const message = result.error?.message ?? result.stderr.trim();

    if (!UNSUPPORTED.test(message)) {
      warn(`${formatter} failed for ${target}: ${message.split("\n")[0]}`);
    }

    return content;
  };
}
