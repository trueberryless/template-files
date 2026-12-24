import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  type FleetRepository,
  listRepositories,
  maskPrivateRepositories,
  syncSettings,
} from "./settings.ts";
import { run } from "./shell.ts";

vi.mock("./shell.ts", () => ({ run: vi.fn<typeof run>() }));

function repository(
  name: string,
  deleteBranchOnMerge: boolean
): FleetRepository {
  return { defaultBranch: "main", deleteBranchOnMerge, isPrivate: false, name };
}

beforeEach(() => {
  vi.mocked(run).mockReset();
});

describe("listRepositories", () => {
  test("sorts repositories and leaves out empty ones", () => {
    vi.mocked(run).mockReturnValue(
      [
        repository("owner/b", true),
        { ...repository("owner/empty", true), defaultBranch: "" },
        repository("owner/a", false),
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")
    );

    expect(listRepositories("owner").map(({ name }) => name)).toEqual([
      "owner/a",
      "owner/b",
    ]);
    expect(vi.mocked(run).mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining(["--no-archived", "--source"])
    );
  });
});

describe("maskPrivateRepositories", () => {
  test("masks only private repositories on GitHub Actions", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("GITHUB_ACTIONS", "true");

    maskPrivateRepositories([
      repository("owner/a", true),
      { ...repository("owner/secret", true), isPrivate: true },
    ]);

    expect(info.mock.calls).toEqual([["::add-mask::owner/secret"]]);
    info.mockRestore();
    vi.unstubAllEnvs();
  });
});

describe("syncSettings", () => {
  test("never names a private repository", () => {
    const secret = { ...repository("owner/secret", false), isPrivate: true };

    expect(syncSettings([secret], false).report).toContain(
      "- **private repository**: enable"
    );

    vi.mocked(run).mockImplementationOnce(() => {
      throw new Error("Command failed: gh api repos/owner/secret");
    });

    const { failed, report } = syncSettings([secret], false);

    expect(failed).toBe(true);
    expect(report).toContain("- **private repository**: failed");
    expect(report).not.toContain("secret");
  });

  const repositories = [
    repository("owner/a", false),
    repository("owner/b", true),
  ];

  test("updates only the repositories that differ", () => {
    expect(syncSettings(repositories, false)).toEqual({
      failed: false,
      report: [
        "## Setting changes for 2 repositories",
        "",
        "- **owner/a**: enable `delete_branch_on_merge`",
      ].join("\n"),
    });
    expect(run).toHaveBeenCalledExactlyOnceWith("gh", [
      "api",
      "-X",
      "PATCH",
      "repos/owner/a",
      "--silent",
      "-F",
      "delete_branch_on_merge=true",
    ]);
  });

  test("changes nothing in a dry run", () => {
    expect(syncSettings(repositories, true).report).toContain(
      "Planned setting changes"
    );
    expect(run).not.toHaveBeenCalled();
  });

  test("continues after a repository that fails", () => {
    vi.mocked(run).mockImplementationOnce(() => {
      throw new Error("HTTP 403\ndetails");
    });

    const { failed, report } = syncSettings(
      [repository("owner/a", false), repository("owner/c", false)],
      false
    );

    expect(failed).toBe(true);
    expect(report).toContain(
      "- **owner/a**: failed, HTTP 403\n- **owner/c**: enable"
    );
  });
});
