import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { detectFormatter } from "./formatter.ts";

describe("detectFormatter", () => {
  let root: string;
  const write = (name: string, value: unknown) =>
    writeFileSync(join(root, name), JSON.stringify(value));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "formatter-"));
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  test("finds nothing without a formatter dependency", () => {
    expect(detectFormatter(root)).toBeUndefined();
    write("package.json", {});
    expect(detectFormatter(root)).toBeUndefined();
  });

  test("prefers oxfmt over Prettier only with an oxfmt config", () => {
    write("package.json", { devDependencies: { oxfmt: "1", prettier: "3" } });
    expect(detectFormatter(root)).toBe("prettier");

    write(".oxfmtrc.json", {});
    expect(detectFormatter(root)).toBe("oxfmt");
  });

  test("uses the formatter of Vite+", () => {
    write("package.json", { devDependencies: { "vite-plus": "0.2" } });
    expect(detectFormatter(root)).toBe("vp");
  });
});
