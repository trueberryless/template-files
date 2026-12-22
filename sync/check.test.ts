import { describe, expect, test } from "vitest";

import { isEnvironmentFailure } from "./check.ts";

describe("isEnvironmentFailure", () => {
  test.each([
    "getaddrinfo ENOTFOUND api.github.com",
    "TypeError: fetch failed",
    "Error: GITHUB_TOKEN is required",
  ])("recognizes %s", (output) => {
    expect(isEnvironmentFailure(output)).toBe(true);
  });

  test("leaves real failures alone", () => {
    expect(isEnvironmentFailure("SyntaxError: Unexpected token '}'")).toBe(
      false
    );
  });
});
