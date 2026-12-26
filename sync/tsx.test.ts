import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { replaceTsx } from "./tsx.ts";

describe("replaceTsx", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "tsx-"));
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
    const content = "#!/usr/bin/env tsx\nconst a: string = 'a'\n";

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
      "#!/usr/bin/env node\nconst a: string = 'a'\n"
    );
  });

  test.each([
    ["an enum", "enum A { B }"],
    ["a namespace", "namespace A { export const b = 1 }"],
    ["a decorator", "@register\nclass A {}"],
    ["a local import", 'import { a } from "../shared/a"'],
    ["an aliased import", 'import { a } from "@/a"'],
  ])("keeps the runner for %s", (_name, content) => {
    expect(replace(content, { run: "tsx run.ts" })).toBeUndefined();
  });

  test("keeps the runner when a script uses it in another way", () => {
    expect(
      replace("export {}", { dev: "tsx watch run.ts", run: "tsx run.ts" })
    ).toBeUndefined();
  });

  test("keeps a runner that no script uses", () => {
    expect(replace("export {}", { build: "astro build" })).toBeUndefined();
  });
});
