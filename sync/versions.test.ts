import { describe, expect, test } from "vitest";

import { findDowngrades, keepHigherVersions } from "./versions.ts";

describe("keepHigherVersions", () => {
  test("never lowers a dependency or the package manager", () => {
    const ours = {
      packageManager: "pnpm@12.6.0",
      devDependencies: {
        prettier: "3.10.1",
        "prettier-plugin-astro": "^1.1.1",
      },
    };
    const merged = {
      packageManager: "pnpm@11.28.0",
      devDependencies: { prettier: "3.9.9", "prettier-plugin-astro": "1.1.0" },
    };

    expect(keepHigherVersions(ours, merged)).toEqual(ours);
  });

  test("takes higher template versions and the template on a tie", () => {
    const merged = {
      packageManager: "pnpm@12.6.0",
      devDependencies: { knip: "^6.0.0", vitest: "5.0.0" },
    };

    expect(
      keepHigherVersions(
        {
          packageManager: "pnpm@11.0.0",
          devDependencies: { knip: "^5.0.0", vitest: "^5.0.0" },
        },
        merged
      )
    ).toEqual(merged);
  });

  test.each([
    "workspace:*",
    "catalog:",
    "link:../a",
    "file:../a",
    "npm:other@^1.0.0",
  ])("keeps the repository's %s", (version) => {
    expect(
      keepHigherVersions(
        { dependencies: { a: version } },
        { dependencies: { a: "^9.0.0" } }
      )
    ).toEqual({ dependencies: { a: version } });
  });
});

describe("findDowngrades", () => {
  test("lists lowered versions only", () => {
    expect(
      findDowngrades(
        {
          packageManager: "pnpm@12.6.0",
          devDependencies: { a: "^2.0.0", b: "1.0.0" },
        },
        {
          packageManager: "pnpm@11.0.0",
          devDependencies: { a: "^1.0.0", b: "1.1.0" },
        }
      )
    ).toEqual([
      "packageManager: 12.6.0 → 11.0.0",
      "devDependencies.a: ^2.0.0 → ^1.0.0",
    ]);
  });
});
