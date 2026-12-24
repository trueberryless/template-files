import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { applyOperation } from "./operations.ts";
import { getExtraIgnorePatterns, removePrettier } from "./prettier.ts";

const templatesPath = resolve(import.meta.dirname, "../templates");

describe("removePrettier", () => {
  test("drops the Prettier packages and keeps the others", () => {
    const text = JSON.stringify({
      dependencies: { astro: "7" },
      devDependencies: {
        "@trivago/prettier-plugin-sort-imports": "7.0.0",
        prettier: "3.10.3",
        "prettier-plugin-astro": "1.1.2",
        vitest: "5",
      },
    });

    expect(JSON.parse(removePrettier(text))).toEqual({
      dependencies: { astro: "7" },
      devDependencies: { vitest: "5" },
    });
  });

  test("lets the scripts that ran Prettier run oxfmt", () => {
    const text = JSON.stringify({
      scripts: {
        build: "astro build",
        check: "prettier . --check && tsc",
        format: "prettier . --write --cache --ignore-unknown",
        "format:check": "prettier . --check",
      },
    });

    expect(JSON.parse(removePrettier(text)).scripts).toEqual({
      build: "astro build",
      check: "oxfmt --check . && tsc",
      format: "oxfmt --write .",
      "format:check": "oxfmt --check .",
    });
  });

  test("returns a file without Prettier as it is", () => {
    const text = '{"scripts": {"format": "oxfmt --write ."}}';

    expect(removePrettier(text)).toBe(text);
  });
});

describe("getExtraIgnorePatterns", () => {
  test("returns only the patterns the repository added", () => {
    const existing = "# Data\nsrc/data.json\n\ndist/\n*.test.*\n";

    expect(getExtraIgnorePatterns(existing, "# Build\ndist/\n")).toEqual([
      "src/data.json",
    ]);
  });
});

describe("the move-ignore-patterns operation", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "prettier-"));
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  test("adds the patterns of the repository to the oxfmt config once", () => {
    const configPath = join(root, ".oxfmtrc.json");
    const operation = {
      source: ".prettierignore",
      target: ".oxfmtrc.json",
      type: "move-ignore-patterns",
    } as const;
    writeFileSync(configPath, '{"ignorePatterns":["dist/"]}');
    writeFileSync(join(root, ".prettierignore"), "dist/\nsrc/data.json\n");

    applyOperation(operation, templatesPath, root);
    applyOperation(operation, templatesPath, root);

    expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual({
      ignorePatterns: ["dist/", "src/data.json"],
    });
  });
});
