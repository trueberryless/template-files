import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { findPackageJSON, stripTypeScriptTypes } from "node:module";
import { join, normalize } from "node:path";
import { pathToFileURL } from "node:url";

const RUNNER_NAME_RE = /(?<![\w.-])(?:tsx|ts-node)(?![\w-])/;
const RUNNER_SCRIPT_RE =
  /^(?:(?:pnpm exec|pnpm|npx) )?(?:tsx|ts-node) ([\w./-]+\.m?ts)((?: [^&|;<>`$()]*)?)$/;
const RUNNER_SHEBANG_RE = /^#!.*\b(?:tsx|ts-node)\b.*/;
const RUNNER_USE_PATTERN =
  "(^|[^.,{[:alnum:]_-])(tsx|ts-node)( [[:alnum:]_./-]+\\.[cm]?ts|$)";
const DECORATOR_RE = /^\s*@\w/m;
const IMPORT_RE =
  /^import\s+(?:\w+|\{([^{}]*)\})\s+from\s+["']([^"']+)["'];?/gm;
const OTHER_IMPORT_RE =
  /(?:^|[;}])\s*import\b(?!\.meta)|\b(?:import|require)\s*(?:\(|\/[*/])|\bfrom\s*["']/m;

/**
 * Lets the `package.json` scripts that ran tsx or ts-node run Node.js and drops the runner. Every file they run has to
 * be an ES module that works with type stripping alone and only imports what Node.js provides, because other imports
 * can't be checked here. If one of them doesn't, or something else uses the runner, it stays for all of them.
 */
export function replaceTsx(text: string, root: string) {
  const manifest = JSON.parse(text) as Manifest;
  const files = new Set<string>();
  const replaced: [name: string, script: string][] = [];

  for (const [name, script] of Object.entries(manifest.scripts ?? {})) {
    if (!RUNNER_NAME_RE.test(script)) continue;

    const [, file, args] = RUNNER_SCRIPT_RE.exec(script) ?? [];
    if (!file || !isStrippable(join(root, file))) return text;

    files.add(normalize(file));
    replaced.push([name, `node ${file}${args}`]);
  }

  if (files.size === 0 || isRunnerUsedElsewhere(root, files)) return text;

  for (const [name, script] of replaced) manifest.scripts![name] = script;

  for (const dependencies of [
    manifest.dependencies,
    manifest.devDependencies,
  ]) {
    delete dependencies?.["tsx"];
    delete dependencies?.["ts-node"];
  }

  for (const file of files) {
    const path = join(root, file);
    const content = readFileSync(path, "utf8");
    const updated = content.replace(RUNNER_SHEBANG_RE, "#!/usr/bin/env node");
    if (updated !== content) writeFileSync(path, updated);
  }

  return `${JSON.stringify(manifest, undefined, 2)}\n`;
}

function isStrippable(file: string) {
  if (!existsSync(file) || !isModule(file)) return false;

  try {
    const code = stripTypeScriptTypes(
      readFileSync(file, "utf8").replace(/^#!.*/, "")
    );
    const rest = code.replace(
      IMPORT_RE,
      (statement, names: string | undefined, specifier: string) =>
        hasExports(specifier, names) ? "" : statement
    );

    return !DECORATOR_RE.test(code) && !OTHER_IMPORT_RE.test(rest);
  } catch {
    return false;
  }
}

function isModule(file: string) {
  if (file.endsWith(".mts")) return true;

  const path = findPackageJSON(pathToFileURL(file));
  if (!path) return false;

  const { type } = JSON.parse(readFileSync(path, "utf8")) as Manifest;

  return type === "module";
}

/** Type stripping keeps an imported type that isn't marked as one, and Node.js then fails to find the export. */
function hasExports(specifier: string, names = "") {
  const builtin = process.getBuiltinModule(specifier);
  if (!builtin) return false;

  return names
    .split(",")
    .map((name) => name.trim().split(/\s+as\s+/)[0]!)
    .every((name) => name === "" || name === "default" || name in builtin);
}

function isRunnerUsedElsewhere(root: string, files: Set<string>) {
  const { status } = spawnSync(
    "git",
    [
      "grep",
      "--untracked",
      "--quiet",
      "-E",
      RUNNER_USE_PATTERN,
      "--",
      ".",
      ":!package.json",
      ":!pnpm-lock.yaml",
      ":!*.md",
      ...[...files].map((file) => `:!${file}`),
    ],
    { cwd: root }
  );

  return status !== 1;
}

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  type?: string;
}
