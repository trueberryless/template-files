import { spawnSync } from "node:child_process";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  getMirrorRefspecs,
  mirrorRepository,
  readMirrorConfig,
  readTangledBranch,
  selectMirrorRepositories,
} from "./mirror.ts";
import { run } from "./shell.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn<typeof spawnSync>() }));
vi.mock("./shell.ts", () => ({ run: vi.fn<typeof run>() }));

function mockTangled(status: number, stdout: string, stderr = "") {
  vi.mocked(spawnSync).mockReturnValue({ status, stderr, stdout } as never);
}

beforeEach(() => {
  vi.mocked(run).mockReset();
});

describe("getMirrorRefspecs", () => {
  test("selects the default branch and the tags only", () => {
    expect(getMirrorRefspecs("master")).toEqual([
      "+refs/heads/master:refs/heads/master",
      "+refs/tags/*:refs/tags/*",
    ]);
  });
});

describe("selectMirrorRepositories", () => {
  test("leaves out opted-out and excluded repositories", () => {
    const repositories = ["a", "b", "c", "unlisted"].map((name) => ({
      defaultBranch: "main",
      deleteBranchOnMerge: true,
      isPrivate: false,
      name: `owner/${name}`,
    }));

    expect(
      selectMirrorRepositories(repositories, {
        excluded: ["owner/c"],
        repositories: [{ name: "owner/a" }, { mirror: false, name: "owner/b" }],
      }).map(({ name }) => name)
    ).toEqual(["owner/a", "owner/unlisted"]);
  });

  test("never mirrors private repositories", () => {
    const repository = {
      defaultBranch: "main",
      deleteBranchOnMerge: true,
      isPrivate: true,
      name: "owner/private",
    };

    expect(
      selectMirrorRepositories([repository], {
        excluded: [],
        repositories: [{ mirror: true, name: "owner/private" }],
      })
    ).toEqual([]);
  });

  test("never mirrors the Tangled-primary nix repository", () => {
    expect(readMirrorConfig().excluded).toContain("trueberryless/nix");
  });
});

describe("readTangledBranch", () => {
  test("reads the commit of a branch", () => {
    mockTangled(0, "abc123\trefs/heads/main\n");
    expect(readTangledBranch("owner/a", "main")).toEqual({
      commit: "abc123",
      exists: true,
    });
  });

  test("tells a missing repository apart from other failures", () => {
    mockTangled(
      128,
      "",
      "fatal: repository 'https://tangled.org/felixs.dev/a/' not found"
    );
    expect(readTangledBranch("owner/a", "main").exists).toBe(false);

    mockTangled(128, "", "fatal: unable to access: timeout");
    expect(() => readTangledBranch("owner/a", "main")).toThrow(
      /could not be read.*timeout/
    );
  });
});

describe("mirrorRepository", () => {
  test("clones from GitHub and pushes the selected refs", () => {
    mockTangled(0, "");
    mirrorRepository("owner/a", "main", "token");

    const [clone, push] = vi.mocked(run).mock.calls;

    expect(clone?.[1].slice(0, 3)).toEqual([
      "clone",
      "--mirror",
      "https://github.com/owner/a.git",
    ]);
    expect(push?.[1]).toEqual([
      "push",
      "git@tangled.org:felixs.dev/a",
      ...getMirrorRefspecs("main"),
    ]);
    expect(push?.[3]).toBeUndefined();
  });

  test("fails with a clear message when the repository is missing on Tangled", () => {
    mockTangled(128, "", "fatal: repository not found");

    expect(() => mirrorRepository("owner/a", "main", "token")).toThrow(
      /'felixs\.dev\/a' does not exist on Tangled/
    );
    expect(run).not.toHaveBeenCalled();
  });
});
