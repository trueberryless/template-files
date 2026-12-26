import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse } from "yaml";

import { type Project, adaptCiWorkflow, readProject } from "./ci.ts";

const TEMPLATE = readFileSync(
  resolve(import.meta.dirname, "../templates/.github/workflows/ci.yaml"),
  "utf8"
);
const ALL_SCRIPTS = [
  "build",
  "check",
  "format:check",
  "knip",
  "lint",
  "test",
  "test:coverage",
];

function project(scripts: string[], hasPlaywright = false): Project {
  return {
    hasAffectedTests: scripts.includes("test"),
    hasPlaywright,
    scripts: new Set(scripts),
  };
}

function adapt(input: Project, fullHistory = false) {
  return parse(adaptCiWorkflow(TEMPLATE, input, fullHistory) ?? "") as {
    on: Record<string, unknown>;
    jobs: Record<
      string,
      {
        needs?: string[];
        steps?: {
          id?: string;
          if?: string;
          name?: string;
          run?: string;
          with?: Record<string, unknown>;
        }[];
      }
    >;
  };
}

function runs(workflow: ReturnType<typeof adapt>, job: string) {
  return (workflow.jobs[job]?.steps ?? []).flatMap(({ run }) =>
    run ? [run] : []
  );
}

describe("adaptCiWorkflow", () => {
  test("keeps the template as it is when the repository has every script", () => {
    expect(adaptCiWorkflow(TEMPLATE, project(ALL_SCRIPTS, true))).toBe(
      TEMPLATE
    );
  });

  test("removes steps whose script is missing", () => {
    const workflow = adapt(project(["build", "lint"]));

    expect(runs(workflow, "check")).toEqual([
      "pnpm install --frozen-lockfile",
      "pnpm lint",
      "pnpm build",
    ]);
  });

  test("removes the end-to-end job without a Playwright config", () => {
    const workflow = adapt(project(ALL_SCRIPTS));

    expect(workflow.jobs["e2e"]).toBeUndefined();
    expect(workflow.jobs["ci"]?.needs).toEqual(["check", "test"]);
  });

  test("runs the plain test script without a coverage script", () => {
    const workflow = adapt(project(["build", "test"]));

    expect(runs(workflow, "test")).toEqual([
      "pnpm install --frozen-lockfile",
      expect.stringContaining('pnpm test --changed "$base"'),
      "pnpm test",
    ]);
    expect(
      workflow.jobs["test"]?.steps?.some(({ name }) =>
        /coverage/i.test(name ?? "")
      )
    ).toBe(false);
  });

  test("checks out the full history only in jobs that build", () => {
    const workflow = adapt(project(ALL_SCRIPTS, true), true);
    const getCheckout = (job: string) => workflow.jobs[job]?.steps?.[0]?.with;

    expect(getCheckout("check")).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
    });
    expect(getCheckout("e2e")).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
    });
    expect(getCheckout("test")).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
    });
  });

  test("always runs the full suite without affected tests", () => {
    const workflow = adapt({
      ...project(ALL_SCRIPTS),
      hasAffectedTests: false,
    });
    const steps = workflow.jobs["test"]?.steps ?? [];

    expect(workflow.on).not.toHaveProperty("schedule");
    expect(steps[0]?.with).toEqual({ "persist-credentials": false });
    expect(steps.map(({ id }) => id)).not.toContain("affected");
    expect(
      steps.find(({ run }) => run === "pnpm test:coverage")
    ).not.toHaveProperty("if");
    expect(steps.at(-1)?.if).toBe("${{ !cancelled() }}");
  });

  test("returns no workflow for a repository without scripts", () => {
    expect(adaptCiWorkflow(TEMPLATE, project([]))).toBeUndefined();
  });
});

describe("readProject", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "project-"));
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  function write(file: string, content: unknown) {
    const path = join(directory, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(content));
  }

  test.each([
    ["vitest", true],
    ["vitest run", true],
    ["pnpm build && vitest run", false],
    ["vitest run && tsc", false],
    ["renovate-config-validator --strict", false],
  ])(
    "detects whether `%s` takes Vitest arguments",
    (script, hasAffectedTests) => {
      write("package.json", { scripts: { test: script } });

      expect(readProject(directory).hasAffectedTests).toBe(hasAffectedTests);
    }
  );

  test("follows a filter to the workspace package", () => {
    write("package.json", { scripts: { test: "pnpm --filter plugin test" } });
    write("packages/plugin/package.json", {
      name: "plugin",
      scripts: { test: "vitest" },
    });

    expect(readProject(directory).hasAffectedTests).toBe(true);

    write("packages/plugin/package.json", {
      name: "plugin",
      scripts: { test: "pnpm test:unit && pnpm test:e2e" },
    });

    expect(readProject(directory).hasAffectedTests).toBe(false);
  });

  test("runs the full suite when tests build fixture sites", () => {
    write("package.json", { scripts: { test: "vitest run" } });
    write("packages/plugin/tests/fixtures/basics/page.json", {});

    expect(readProject(directory).hasAffectedTests).toBe(true);

    write("packages/plugin/tests/fixtures/basics/astro.config.ts", {});

    expect(readProject(directory).hasAffectedTests).toBe(false);
  });
});
