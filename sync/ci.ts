import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Document, isMap, isScalar, isSeq, parseDocument } from "yaml";

const PLAYWRIGHT_CONFIGS = [
  "playwright.config.ts",
  "playwright.config.mts",
  "playwright.config.js",
  "playwright.config.mjs",
];
const PNPM_COMMANDS = new Set(["add", "dlx", "exec", "i", "install", "run"]);
const PNPM_FILTER_RE = /^pnpm\s+--filter\s+(\S+)\s+(?:run\s+)?([\w:.-]+)$/;
const VITEST_RE = /^vitest(?:\s+run)?$/;
const PNPM_SCRIPT_RE = /^pnpm\s+(?:--silent\s+)?(?:run\s+)?([\w:.-]+)/;

export interface Project {
  /** Whether the test job can run only the affected tests: `pnpm test` is Vitest and no test builds a fixture site. */
  hasAffectedTests: boolean;
  hasPlaywright: boolean;
  scripts: Set<string>;
}

export function readProject(path: string): Project {
  const { scripts = {} } = readManifest(join(path, "package.json"));

  return {
    hasAffectedTests: isVitest(scripts["test"], path) && !hasFixtureSites(path),
    hasPlaywright: PLAYWRIGHT_CONFIGS.some((name) =>
      existsSync(join(path, name))
    ),
    scripts: new Set(Object.keys(scripts)),
  };
}

function isVitest(script: string | undefined, path: string) {
  if (script === undefined) return false;
  if (VITEST_RE.test(script)) return true;

  const [, name, target] = PNPM_FILTER_RE.exec(script) ?? [];
  if (!name || !target) return false;

  return globSync("{*,packages/*}/package.json", { cwd: path })
    .map((file) => readManifest(join(path, file)))
    .some(
      (manifest) =>
        manifest.name === name &&
        VITEST_RE.test(manifest.scripts?.[target] ?? "")
    );
}

/** A fixture site is built in its own process, so Vitest can't tell which source files its tests depend on. */
function hasFixtureSites(path: string) {
  return (
    globSync("**/fixtures/**/{astro,nuxt,vite}.config.*", {
      cwd: path,
      exclude: (name) => name === "node_modules",
    }).length > 0
  );
}

function readManifest(path: string): Manifest {
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Manifest)
    : {};
}

/**
 * Trims the CI workflow template to what a repository can run: steps that call a missing `package.json` script are
 * removed, the end-to-end job only stays with a Playwright config, the test job falls back to `pnpm test` without a
 * `test:coverage` script, and the final `ci` job only waits for the jobs that are left. Returns `undefined` when no job
 * is left, because the repository has nothing for CI to run. Without affected tests, the test job always
 * runs the full suite, and the weekly run that makes up for them is dropped. With `fullHistory`, the jobs that build
 * check out every commit instead of only the latest one.
 */
export function adaptCiWorkflow(
  template: string,
  project: Project,
  fullHistory = false
): string | undefined {
  const document = parseDocument(template);
  const jobs = document.get("jobs");
  if (!isMap(jobs)) return template;

  if (!project.hasPlaywright) jobs.delete("e2e");
  adaptTestJob(document, project);
  if (!project.hasAffectedTests) removeAffectedTests(document);

  for (const pair of jobs.items) {
    const steps = document.getIn(["jobs", pair.key, "steps"]);
    if (!isSeq(steps)) continue;

    steps.items = steps.items.filter((step) => {
      const run = isMap(step) ? step.get("run") : undefined;
      const script = typeof run === "string" ? getScript(run) : undefined;

      return script === undefined || project.scripts.has(script);
    });
  }

  const names = jobs.items.map(({ key }) => String(key));

  for (const name of names) {
    if (name !== "ci" && !hasScriptStep(document, name)) jobs.delete(name);
  }

  const remaining = new Set(
    jobs.items.map(({ key }) => String(key)).filter((name) => name !== "ci")
  );
  if (remaining.size === 0) return undefined;

  if (fullHistory) {
    for (const name of remaining) fetchFullHistory(document, name);
  }

  const needs = document.getIn(["jobs", "ci", "needs"]);

  if (isSeq(needs)) {
    needs.items = needs.items.filter(
      (item) => isScalar(item) && remaining.has(String(item.value))
    );
  }

  return document.toString({ flowCollectionPadding: false, lineWidth: 0 });
}

function adaptTestJob(document: Document, { scripts }: Project) {
  if (scripts.has("test:coverage") || !scripts.has("test")) return;

  const steps = document.getIn(["jobs", "test", "steps"]);
  if (!isSeq(steps)) return;

  // Without a coverage script there is no report to summarize or upload, so only the plain test run stays.
  steps.items = steps.items.flatMap((step) => {
    if (!isMap(step)) return [step];

    const run = step.get("run");
    const name = String(step.get("name") ?? "");

    if (typeof run === "string" && getScript(run) === "test:coverage") {
      step.set("run", "pnpm test");
      if (name) step.set("name", name.replace(/ with coverage$/i, ""));
      return [step];
    }

    return /coverage/i.test(name) ? [] : [step];
  });
}

function removeAffectedTests(document: Document) {
  document.deleteIn(["on", "schedule"]);

  const steps = document.getIn(["jobs", "test", "steps"]);
  if (!isSeq(steps)) return;

  steps.items = steps.items.filter(
    (step) => !isMap(step) || step.get("id") !== "affected"
  );

  for (const step of steps.items) {
    if (!isMap(step)) continue;

    if (step.has("with")) step.deleteIn(["with", "fetch-depth"]);

    if (step.get("id") === "full") {
      step.delete("id");
      step.delete("if");
    } else if (String(step.get("if")).includes("steps.full")) {
      step.set("if", "${{ !cancelled() }}");
    }
  }
}

function fetchFullHistory(document: Document, job: string) {
  const steps = document.getIn(["jobs", job, "steps"]);
  if (!isSeq(steps)) return;

  const maps = steps.items.filter((step) => isMap(step));
  const hasBuild = maps.some((step) => {
    const run = step.get("run");
    return typeof run === "string" && getScript(run) === "build";
  });
  if (!hasBuild) return;

  for (const step of maps) {
    if (String(step.get("uses")).startsWith("actions/checkout@")) {
      step.setIn(["with", "fetch-depth"], 0);
    }
  }
}

function hasScriptStep(document: Document, job: string) {
  const steps = document.getIn(["jobs", job, "steps"]);
  if (!isSeq(steps)) return false;

  return steps.items.some((step) => {
    const run = isMap(step) ? step.get("run") : undefined;
    return typeof run === "string" && /\bpnpm\s+(?!install\b)/.test(run);
  });
}

function getScript(run: string) {
  const script = PNPM_SCRIPT_RE.exec(run.trim())?.[1];
  return script && !PNPM_COMMANDS.has(script) ? script : undefined;
}

interface Manifest {
  name?: string;
  scripts?: Record<string, string>;
}
