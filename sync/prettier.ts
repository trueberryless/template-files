const PRETTIER_COMMAND_RE = /\bprettier\b[^&|;]*/g;
const PRETTIER_PACKAGES = new Set([
  "@trivago/prettier-plugin-sort-imports",
  "prettier",
  "prettier-plugin-astro",
]);

/** Patterns the `.prettierignore` template had before, which repositories still carry. */
const FORMER_TEMPLATE_PATTERNS = ["*.spec.*", "*.test.*"];

/** Drops the Prettier packages from a `package.json` and lets the scripts that ran Prettier run oxfmt. */
export function removePrettier(text: string) {
  const manifest = JSON.parse(text) as Manifest;
  let isChanged = false;

  for (const key of ["dependencies", "devDependencies"] as const) {
    const dependencies = manifest[key];
    if (!dependencies) continue;

    for (const name of Object.keys(dependencies)) {
      if (!PRETTIER_PACKAGES.has(name)) continue;
      delete dependencies[name];
      isChanged = true;
    }
  }

  for (const [name, script] of Object.entries(manifest.scripts ?? {})) {
    const replaced = script
      .replace(PRETTIER_COMMAND_RE, (command) => {
        const flag = command.includes("--check") ? "--check" : "--write";

        return `oxfmt ${flag} .${command.endsWith(" ") ? " " : ""}`;
      })
      .trimEnd();

    if (replaced === script) continue;
    manifest.scripts![name] = replaced;
    isChanged = true;
  }

  return isChanged ? `${JSON.stringify(manifest, undefined, 2)}\n` : text;
}

/** Returns the patterns a repository added to the `.prettierignore` of the template. */
export function getExtraIgnorePatterns(existing: string, template: string) {
  const known = new Set([
    ...getPatterns(template),
    ...FORMER_TEMPLATE_PATTERNS,
  ]);

  return getPatterns(existing).filter((pattern) => !known.has(pattern));
}

function getPatterns(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}
