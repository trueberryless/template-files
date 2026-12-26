const START = "<!-- template-files:start -->";
const END = "<!-- template-files:end -->";
const CHECK_SCRIPT_RE =
  /^(?:check|knip|lint|test|typecheck)(?::[\w-]+)*$|:check$/;
const EXCLUDED_SCRIPT_RE = /:(?:fix|ui|update|watch)$/;
const OXLINT_RE = /^oxlint(?: (?!.*(?:&|\||;|--format|-f )).*)?$/;

/** Lists the check commands of a repository, or returns `undefined` when its `package.json` has none. */
export function createAgentsBlock(packageJson: string) {
  const { scripts = {} } = JSON.parse(packageJson) as {
    scripts?: Record<string, string>;
  };
  const commands = Object.entries(scripts)
    .filter(
      ([name]) => CHECK_SCRIPT_RE.test(name) && !EXCLUDED_SCRIPT_RE.test(name)
    )
    .map(([name, script]) =>
      OXLINT_RE.test(script) ? `pnpm ${name} --format agent` : `pnpm ${name}`
    )
    .toSorted();
  if (commands.length === 0) return undefined;

  return [
    "## Checks",
    "",
    "Run the checks that cover your change after every edit, and all of them before you finish:",
    "",
    ...commands.map((command) => `- \`${command}\``),
    "",
  ].join("\n");
}

/** Replaces the managed block of an `AGENTS.md`, or appends it, and leaves everything around it as it is. */
export function replaceAgentsBlock(
  existing: string | undefined,
  block: string | undefined
) {
  const content = existing ?? "";
  const start = content.indexOf(START);
  const end = content.indexOf(END, start);
  const managed = block && `${START}\n\n${block.trim()}\n\n${END}`;

  if (start !== -1 && end !== -1) {
    return `${content.slice(0, start)}${managed ?? ""}${content.slice(end + END.length)}`;
  }

  // Appending to a file with only one of the markers would let the next sync replace everything in between.
  if (!managed || content.includes(START) || content.includes(END)) {
    return existing;
  }
  if (!content) return `${managed}\n`;

  const separator = content.endsWith("\n") ? "\n" : "\n\n";

  return `${content}${separator}${managed}\n`;
}
