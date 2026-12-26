import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";

const RUNNER_RE =
  /(?:(?:pnpm exec|pnpm|npx) )?\b(?:tsx|ts-node) (?=[\w./-]+\.[cm]?ts\b)/g;
const RUNNER_FILE_RE =
  /(?<![\w-])(?:tsx|ts-node) ([\w./-]+\.[cm]?ts)(?![\w.])/g;
const RUNNER_NAME_RE = /(?<![\w.-])(?:tsx|ts-node)(?![\w-])/;
const RUNNER_SHEBANG_RE = /^#!.*\b(?:tsx|ts-node)\b.*/;
const DECORATOR_RE = /^\s*@\w/m;
const LOCAL_IMPORT_RE =
  /\b(?:from|import|require)\s*\(?\s*["'](?:\.{1,2}\/|[~@#]\/)/;

/**
 * Lets the `package.json` scripts that ran tsx or ts-node run Node.js and drops the runner. Every file they run has to
 * be self-contained and work with type stripping alone. Otherwise the runner stays for all of them.
 */
export function replaceTsx(text: string, root: string) {
  const manifest = JSON.parse(text) as Manifest;
  const scripts = Object.entries(manifest.scripts ?? {}).filter(([, script]) =>
    RUNNER_NAME_RE.test(script)
  );
  const files = new Set(
    scripts.flatMap(([, script]) =>
      [...script.matchAll(RUNNER_FILE_RE)].map(([, file]) => join(root, file!))
    )
  );
  const replaced = scripts.map(
    ([name, script]) => [name, script.replace(RUNNER_RE, "node ")] as const
  );

  if (
    files.size === 0 ||
    replaced.some(([, script]) => RUNNER_NAME_RE.test(script)) ||
    ![...files].every(isStrippable)
  ) {
    return text;
  }

  for (const [name, script] of replaced) manifest.scripts![name] = script;

  for (const dependencies of [
    manifest.dependencies,
    manifest.devDependencies,
  ]) {
    delete dependencies?.["tsx"];
    delete dependencies?.["ts-node"];
  }

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const updated = content.replace(RUNNER_SHEBANG_RE, "#!/usr/bin/env node");
    if (updated !== content) writeFileSync(file, updated);
  }

  return `${JSON.stringify(manifest, undefined, 2)}\n`;
}

function isStrippable(file: string) {
  if (!existsSync(file)) return false;

  const content = readFileSync(file, "utf8");
  if (DECORATOR_RE.test(content) || LOCAL_IMPORT_RE.test(content)) return false;

  try {
    stripTypeScriptTypes(content.replace(/^#!.*/, ""));
    return true;
  } catch {
    return false;
  }
}

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}
