import { describe, expect, test } from "vitest";

import {
  addMissingLines,
  mergeDeep,
  mergeJsonText,
  mergeYamlText,
  replaceSection,
  pruneYamlList,
} from "./content.ts";

describe("mergeDeep", () => {
  test("merges nested objects and lets the override win", () => {
    expect(
      mergeDeep({ a: { b: 1, c: 2 }, d: 1 }, { a: { b: 3 }, e: 4 })
    ).toEqual({ a: { b: 3, c: 2 }, d: 1, e: 4 });
  });

  test("replaces arrays instead of merging them", () => {
    expect(mergeDeep({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
  });
});

describe("mergeJsonText", () => {
  test("creates the file when it does not exist", () => {
    expect(mergeJsonText(undefined, '{"a":1}')).toBe('{\n  "a": 1\n}\n');
  });

  test("keeps unrelated keys", () => {
    expect(JSON.parse(mergeJsonText('{"a":1,"b":2}', '{"b":3}'))).toEqual({
      a: 1,
      b: 3,
    });
  });
});

describe("mergeYamlText", () => {
  test("keeps existing values and adds missing keys", () => {
    const merged = mergeYamlText(
      "allowBuilds:\n  sharp: false\n  extra: true\n",
      "allowBuilds:\n  sharp: true\n  esbuild: false\n"
    );

    expect(merged).toContain("sharp: false");
    expect(merged).toContain("esbuild: false");
    expect(merged).toContain("extra: true");
  });

  test("unions lists", () => {
    expect(
      mergeYamlText("packages:\n  - a\n  - b\n", "packages:\n  - b\n  - c\n")
    ).toBe("packages:\n  - b\n  - c\n  - a\n");
  });

  test("keeps the comments of both files", () => {
    const existing =
      "# builds\nallowBuilds:\n  a: true\n\n# breaks dev\noverrides:\n  # needs 4\n  b: ^4.0.0\n";
    const template =
      "# default builds\nallowBuilds:\n  a: false\n  c: false\n\n# no provenance\nexclude:\n  - d\n";

    expect(mergeYamlText(existing, template)).toBe(
      "# builds\nallowBuilds:\n  a: true\n  c: false\n\n# breaks dev\noverrides:\n  # needs 4\n  b: ^4.0.0\n\n# no provenance\nexclude:\n  - d\n"
    );
  });
});

describe("mergeYamlText comments", () => {
  test("keeps comments in lists, below collections and at the end", () => {
    const text =
      "packages:\n  # docs site\n  - docs\n  - a\n  # - b\nbuilds:\n  a: true\n\n# end\n";

    expect(mergeYamlText(text, "builds:\n  a: false\n")).toBe(text);
  });

  test("keeps a list comment with its item when the template adds items", () => {
    expect(
      mergeYamlText(
        "packages:\n  # docs site\n  - docs\n",
        "packages:\n  - a\n"
      )
    ).toBe("packages:\n  - a\n  # docs site\n  - docs\n");
  });

  test("keeps the comment of each repeated item", () => {
    const text = "packages:\n  - docs # first\n  - docs # second\n";

    expect(mergeYamlText(text, "a: 1\n")).toBe(`${text}a: 1\n`);
  });
});

describe("addMissingLines", () => {
  test("returns the template for new files", () => {
    expect(addMissingLines(undefined, "a\nb\n")).toBe("a\nb\n");
  });

  test("leaves files untouched when nothing is missing", () => {
    expect(addMissingLines("a\nextra\nb\n", "a\nb\n")).toBe("a\nextra\nb\n");
  });

  test("appends missing patterns and keeps extras", () => {
    expect(addMissingLines("a\nextra\n", "a\nb\n")).toBe("a\nextra\nb\n");
  });

  test("brings the comment of a missing pattern along", () => {
    expect(addMissingLines("a\n", "# Section\nb\n")).toBe(
      "a\n\n# Section\nb\n"
    );
  });

  test("drops comments whose patterns already exist", () => {
    expect(addMissingLines("b\n", "# Section\nb\n")).toBe("b\n");
  });
});

describe("replaceSection", () => {
  const template = "## License\n\nMIT\n";

  test("returns the template when there is no README", () => {
    expect(replaceSection(undefined, template, "License")).toBe(template);
  });

  test("replaces only the license section", () => {
    const existing =
      "# Title\n\nText\n\n## License\n\nOld\n\n## Other\n\nKept\n";

    expect(replaceSection(existing, template, "License")).toBe(
      "# Title\n\nText\n\n## License\n\nMIT\n\n## Other\n\nKept\n"
    );
  });

  test("appends the section when missing", () => {
    expect(replaceSection("# Title\n", template, "License")).toBe(
      "# Title\n\n## License\n\nMIT\n"
    );
  });
});

describe("pruneYamlList", () => {
  test("removes version pins and keeps name patterns", () => {
    const text = [
      "# keep",
      "exclude:",
      '  - "@vitest/spy@5.0.3"',
      "  - vitest@5.0.3 || 5.0.4",
      '  - "@astrojs/*"',
      "  - knip",
      "",
    ].join("\n");

    expect(pruneYamlList(text, "exclude")).toBe(
      '# keep\nexclude:\n  - "@astrojs/*"\n  - knip\n'
    );
  });

  test("removes an emptied list", () => {
    expect(pruneYamlList("a: 1\nexclude:\n  - knip@1.0.0\n", "exclude")).toBe(
      "a: 1\n"
    );
  });
});
