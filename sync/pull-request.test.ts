import { beforeEach, describe, expect, test, vi } from "vitest";

import { upsertPullRequest } from "./pull-request.ts";
import { run } from "./shell.ts";

vi.mock("./shell.ts", () => ({ run: vi.fn<typeof run>() }));

const URL = "https://github.com/owner/repo/pull/1";

function mockGh(openPullRequest: string) {
  vi.mocked(run).mockImplementation((_command, args) => {
    if (args[1] === "list") return openPullRequest;
    return args[1] === "edit" ? "" : URL;
  });
}

function getBody(subcommand: string) {
  const args =
    vi.mocked(run).mock.calls.find(([, call]) => call[1] === subcommand)?.[1] ??
    [];

  return args[args.indexOf("--body") + 1];
}

describe("upsertPullRequest", () => {
  beforeEach(() => {
    vi.mocked(run).mockReset();
  });

  test("creates a pull request when none is open", () => {
    mockGh("");

    expect(
      upsertPullRequest("owner/repo", "main", "- entry", "/checkout", "NOTES")
    ).toBe(URL);
    expect(getBody("create")).toMatch(/### Changes:\n- entry\n\nNOTES$/);
  });

  test("replaces the body of an open pull request with the current sync", () => {
    mockGh("1");

    expect(
      upsertPullRequest("owner/repo", "main", "- entry", "/checkout")
    ).toBe(URL);
    expect(getBody("edit")).toMatch(/### Changes:\n- entry$/);
    expect(
      vi.mocked(run).mock.calls.some(([, args]) => args.includes("body"))
    ).toBe(false);
  });
});
