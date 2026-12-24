import { beforeEach, describe, expect, test, vi } from "vitest";

import { type Branch, pruneBranches, selectPrunableBranches } from "./prune.ts";
import { run } from "./shell.ts";

vi.mock("./shell.ts", () => ({ run: vi.fn<typeof run>() }));

const NOW = new Date("2026-12-22T07:00:00Z");
const OLD = "2026-01-01T00:00:00Z";

function branch(name: string, overrides: Partial<Branch> = {}): Branch {
  return {
    commit: "tip",
    committedDate: OLD,
    name,
    pullRequests: [],
    unmergedCommits: 0,
    ...overrides,
  };
}

function select(...branches: Branch[]) {
  return selectPrunableBranches(branches, {
    defaultBranch: "main",
    now: NOW,
    openBaseBranches: ["stacked-base"],
  }).map(({ name }) => name);
}

describe("selectPrunableBranches", () => {
  test("selects merged branches and branches of closed pull requests", () => {
    expect(
      select(
        branch("merged"),
        branch("squashed", {
          pullRequests: [{ headCommit: "tip", state: "MERGED" }],
          unmergedCommits: 2,
        }),
        branch("closed", {
          pullRequests: [{ headCommit: "tip", state: "CLOSED" }],
          unmergedCommits: 2,
        })
      )
    ).toEqual(["merged", "squashed", "closed"]);
  });

  test("keeps branches with unmerged work", () => {
    expect(
      select(
        branch("no-pull-request", { unmergedCommits: 1 }),
        branch("not-comparable", { unmergedCommits: null }),
        branch("commits-after-closing", {
          pullRequests: [{ headCommit: "earlier", state: "CLOSED" }],
          unmergedCommits: 1,
        }),
        branch("reopened-elsewhere", {
          pullRequests: [
            { headCommit: "tip", state: "CLOSED" },
            { headCommit: "tip", state: "OPEN" },
          ],
          unmergedCommits: 1,
        })
      )
    ).toEqual([]);
  });

  test("keeps the default branch, bases of open pull requests and automated branches", () => {
    expect(
      select(
        branch("main"),
        branch("stacked-base"),
        branch("renovate/astro"),
        branch("update-template-files"),
        branch("changeset-release/main")
      )
    ).toEqual([]);
  });

  test("keeps branches that are not older than 90 days", () => {
    expect(
      select(
        branch("day-90", { committedDate: "2026-09-23T07:00:00Z" }),
        branch("day-91", { committedDate: "2026-09-22T07:00:00Z" })
      )
    ).toEqual(["day-91"]);
  });
});

describe("pruneBranches", () => {
  const repository = {
    defaultBranch: "main",
    deleteBranchOnMerge: true,
    isPrivate: false,
    name: "owner/a",
  };

  function getDeletedPaths() {
    return vi
      .mocked(run)
      .mock.calls.filter(([, args]) => args.includes("DELETE"))
      .map(([, args]) => args[3]);
  }

  beforeEach(() => {
    vi.mocked(run)
      .mockReset()
      .mockImplementation((_command, args) =>
        args[1] === "graphql"
          ? [branch("fix/a#1"), branch("wip", { unmergedCommits: 1 })]
              .map((entry) => JSON.stringify(entry))
              .join("\n")
          : ""
      );
  });

  test("only reports in a dry run", () => {
    expect(pruneBranches([repository], { dryRun: true, now: NOW }).report).toBe(
      "## Branches that would be deleted: 1\n\n- **owner/a**: `fix/a#1`"
    );
    expect(getDeletedPaths()).toEqual([]);
  });

  test("deletes the selected branches", () => {
    expect(
      pruneBranches([repository], { dryRun: false, now: NOW }).failed
    ).toBe(false);
    expect(getDeletedPaths()).toEqual([
      "repos/owner/a/git/refs/heads/fix/a%231",
    ]);
  });

  test("names neither private repositories nor their branches", () => {
    const { report } = pruneBranches([{ ...repository, isPrivate: true }], {
      dryRun: true,
      now: NOW,
    });

    expect(report).toContain("- **private repository**: 1 stale");
    expect(report).not.toContain("owner/a");
    expect(report).not.toContain("fix/a");
  });
});
