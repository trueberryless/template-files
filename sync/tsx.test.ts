import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { replaceTsx } from "./tsx.ts";

describe("replaceTsx", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "tsx-"));
    spawnSync("git", ["init", "--quiet"], { cwd: directory });
    writeFileSync(join(directory, "package.json"), '{"type": "module"}');
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  function replace(content: string, scripts: Record<string, string>) {
    writeFileSync(join(directory, "run.ts"), content);

    const text = JSON.stringify({
      devDependencies: { tsx: "4", vitest: "5" },
      scripts,
    });
    const replaced = replaceTsx(text, directory);

    return replaced === text ? undefined : (JSON.parse(replaced) as unknown);
  }

  test("runs the scripts with Node.js and drops the runner", () => {
    const content =
      "#!/usr/bin/env tsx\nimport { join, type ParsedPath } from 'node:path'\nimport fs from 'fs'\nconst a: string = 'a'\n";

    expect(
      replace(content, {
        build: "astro build",
        live: "tsx run.ts --live",
        prebuild: "pnpm exec tsx run.ts",
      })
    ).toEqual({
      devDependencies: { vitest: "5" },
      scripts: {
        build: "astro build",
        live: "node run.ts --live",
        prebuild: "node run.ts",
      },
    });
    expect(readFileSync(join(directory, "run.ts"), "utf8")).toBe(
      content.replace("env tsx", "env node")
    );
  });

  test.each([
    ["an enum", "enum A { B }"],
    ["a namespace", "namespace A { export const b = 1 }"],
    ["a decorator", "@register\nclass A {}"],
    ["a local import", 'import { a } from "../shared/a"'],
    ["an aliased import", 'import { a } from "@/a"'],
    ["an import with a comment", 'import /* a */ "./a.ts"'],
    ["a dynamic import", 'await import("./a.ts")'],
    ["a package import", 'import { type A, b } from "a"'],
    ["an imported type", 'import { PathLike } from "node:fs"'],
  ])("keeps the runner for %s", (_name, content) => {
    expect(replace(content, { run: "tsx run.ts" })).toBeUndefined();
  });

  test.each([
    "tsx watch run.ts",
    "node --import tsx run.ts",
    "cd tools && tsx run.ts",
  ])("keeps the runner when a script runs `%s`", (dev) => {
    expect(replace("export {}", { dev, run: "tsx run.ts" })).toBeUndefined();
  });

  test("keeps the runner for a file that is not an ES module", () => {
    writeFileSync(join(directory, "package.json"), "{}");

    expect(replace("export {}", { run: "tsx run.ts" })).toBeUndefined();
  });

  test.each([
    ["other.ts", "#!/usr/bin/env tsx\n"],
    ["ci.yaml", "- run: pnpm tsx scripts/a.ts\n"],
  ])("keeps the runner when %s needs it", (file, content) => {
    writeFileSync(join(directory, file), content);

    expect(replace("export {}", { run: "tsx run.ts" })).toBeUndefined();
  });

  test("ignores the file extension and the lockfile", () => {
    writeFileSync(join(directory, "pnpm-lock.yaml"), "    - tsx\n");
    writeFileSync(join(directory, "ci.yaml"), "- '*.{ts,tsx}'\n- a.tsx\n");

    expect(replace("export {}", { run: "tsx run.ts" })).toBeDefined();
  });

  test("keeps a runner that no script uses", () => {
    expect(replace("export {}", { build: "astro build" })).toBeUndefined();
  });
});
