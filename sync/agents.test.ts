import { describe, expect, test } from "vitest";

import { createAgentsBlock, replaceAgentsBlock } from "./agents.ts";

const START = "<!-- template-files:start -->";
const END = "<!-- template-files:end -->";

describe("createAgentsBlock", () => {
  test("lists the check scripts and gives oxlint the agent format", () => {
    const block = createAgentsBlock(
      JSON.stringify({
        scripts: {
          build: "astro build",
          check: "astro check",
          format: "oxfmt --write .",
          "format:check": "oxfmt --check .",
          lint: "oxlint",
          "lint:check": "oxlint --deny-warnings",
          "lint:css": "stylelint '**/*.css'",
          "lint:fix": "oxlint --fix",
          test: "vitest run",
          "test:watch": "vitest",
          "test:e2e": "playwright test",
        },
      })
    );

    expect(block?.split("\n").filter((line) => line.startsWith("-"))).toEqual([
      "- `pnpm check`",
      "- `pnpm format:check`",
      "- `pnpm lint --format agent`",
      "- `pnpm lint:check --format agent`",
      "- `pnpm lint:css`",
      "- `pnpm test`",
      "- `pnpm test:e2e`",
    ]);
  });

  test("does not add a flag to a script that chains commands", () => {
    expect(
      createAgentsBlock(JSON.stringify({ scripts: { lint: "oxlint && tsc" } }))
    ).toContain("- `pnpm lint`");
  });

  test("returns nothing without check scripts", () => {
    expect(
      createAgentsBlock(JSON.stringify({ scripts: { build: "astro build" } }))
    ).toBeUndefined();
  });
});

describe("replaceAgentsBlock", () => {
  test("creates the file", () => {
    expect(replaceAgentsBlock(undefined, "a\n")).toBe(
      `${START}\n\na\n\n${END}\n`
    );
  });

  test("appends the block to a file without one", () => {
    expect(replaceAgentsBlock("# Rules\n", "a")).toBe(
      `# Rules\n\n${START}\n\na\n\n${END}\n`
    );
  });

  test("changes nothing outside the block", () => {
    const existing = `#  Rules\n${START}\nold\n${END}\n\n\n*  mine`;

    expect(replaceAgentsBlock(existing, "a")).toBe(
      `#  Rules\n${START}\n\na\n\n${END}\n\n\n*  mine`
    );
  });

  test.each([`${START}\nmine\n`, `mine\n${END}\n`, `${END}\nmine\n${START}\n`])(
    "leaves a file with unmatched markers alone",
    (existing) => {
      expect(replaceAgentsBlock(existing, "a")).toBe(existing);
    }
  );

  test("leaves a repository without checks alone", () => {
    expect(replaceAgentsBlock(undefined, undefined)).toBeUndefined();
    expect(replaceAgentsBlock("# Rules\n", undefined)).toBe("# Rules\n");
  });
});
