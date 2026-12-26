import { spawnSync } from "node:child_process";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { parseConfig } from "./config.ts";
import {
  type FleetReport,
  type RepositoryReport,
  type WorkflowRun,
  formatFleetReport,
  inspectRepository,
  selectFailingWorkflows,
  truncateBody,
  upsertIssue,
} from "./fleet.ts";
import { run } from "./shell.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn<typeof spawnSync>() }));
vi.mock("./shell.ts", () => ({ run: vi.fn<typeof run>() }));

const NOW = new Date("2026-12-21T07:00:00Z");
const LOCK = JSON.stringify({ commit: "1111111aaaa", files: {} });

function repository(
  name: string,
  overrides: Partial<RepositoryReport> = {}
): RepositoryReport {
  return {
    errors: [],
    failingWorkflows: [],
    isSynced: undefined,
    name,
    npm: undefined,
    pullRequests: [],
    staleBranches: [],
    tangled: undefined,
    website: undefined,
    ...overrides,
  };
}

function pullRequest(
  number: number,
  author: string,
  age: number,
  branch = "fix/a"
) {
  return {
    age,
    author,
    branch,
    number,
    url: `https://github.com/owner/b/pull/${number}`,
  };
}

function workflowRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    conclusion: "failure",
    createdAt: "2026-12-19T07:00:00Z",
    event: "push",
    status: "completed",
    url: "https://example.com/run",
    workflowName: "CI",
    ...overrides,
  };
}

const REPORT: FleetReport = {
  archived: ["owner/old"],
  commit: "abcdef1234",
  date: "2026-12-21",
  privateCount: 2,
  repositories: [
    repository("owner/b", {
      errors: [{ check: "npm", message: "a | b" }],
      failingWorkflows: [
        { age: 2, name: "CI", url: "https://example.com/run" },
      ],
      isSynced: true,
      npm: { latest: "1.0.0", name: "b", version: "1.1.0" },
      pullRequests: [
        pullRequest(9, "app/renovate", 14),
        pullRequest(4, "app/renovate", 15),
        pullRequest(7, "app/bot", 8, "changeset-release/main"),
        pullRequest(2, "app/bot", 1, "update-template-files"),
        pullRequest(3, "app/bot", 2, "update-template-files"),
        pullRequest(5, "owner", 14),
        pullRequest(6, "owner", 15),
        pullRequest(8, "contributor", 0),
      ],
      staleBranches: [{ age: 120, name: "wip" }],
      tangled: { age: 1, github: "2222222bbbb", tangled: "3333333cccc" },
      website: { status: "404", url: "https://b.example.com/" },
    }),
    repository("owner/a", {
      isSynced: false,
      pullRequests: [pullRequest(1, "app/bot", 7, "changeset-release/main")],
      tangled: { age: 4, github: "2222222bbbb", tangled: undefined },
      website: { status: "403", url: "https://a.example.com/" },
    }),
    repository("owner/c", {
      isSynced: true,
      npm: { latest: "1.0.0", name: "c", version: "1.0.0" },
      tangled: { age: 0, github: "2222222bbbb", tangled: "3333333cccc" },
      website: { status: "200", url: "https://c.example.com/" },
    }),
  ],
};

beforeEach(() => {
  vi.mocked(run).mockReset();
});

describe("formatFleetReport", () => {
  test("lists what needs attention, sorted by repository", () => {
    expect(formatFleetReport(REPORT)).toMatchInlineSnapshot(`
      "Checked 3 repositories on 2026-12-21 against template-files \`abcdef1\`. 2 private repositories are left out.

      ### Open pull requests

      | Repository | Author | Pull requests |
      | --- | --- | --- |
      | owner/b | app/bot | [#3](https://github.com/owner/b/pull/3) 2d |
      | owner/b | app/renovate | [#4](https://github.com/owner/b/pull/4) 15d ⚠️ |
      | owner/b | contributor | [#8](https://github.com/owner/b/pull/8) 0d |
      | owner/b | owner | [#6](https://github.com/owner/b/pull/6) 15d ⚠️ |

      ### Failing CI on the default branch

      | Repository | Workflow | Failed |
      | --- | --- | --- |
      | owner/b | [CI](https://example.com/run) | 2d ago |

      ### Websites that don't load

      | Repository | Website | Status |
      | --- | --- | --- |
      | owner/b | https://b.example.com/ | 404 |

      ### Release pull requests pending for more than 7 days

      | Repository | Pull request | Age |
      | --- | --- | --- |
      | owner/b | [#7](https://github.com/owner/b/pull/7) | 8d |

      ### Unmerged branches older than 90 days

      | Repository | Branch | Age |
      | --- | --- | --- |
      | owner/b | \`wip\` | 120d |

      ### Repositories that were never synced

      | Repository |
      | --- |
      | owner/a |

      ### Tangled mirrors that lag behind

      | Repository | GitHub | Tangled |
      | --- | --- | --- |
      | owner/a | \`2222222\` | missing |
      | owner/b | \`2222222\` | \`3333333\` |

      ### Versions that differ from npm

      | Package | Repository version | npm |
      | --- | --- | --- |
      | \`b\` | 1.1.0 | 1.0.0 |

      ### Archived repositories in \`repositories.json\`

      | Repository |
      | --- |
      | owner/old |

      ### Failed checks

      | Repository | Check | Error |
      | --- | --- | --- |
      | owner/b | npm | a \\| b |"
    `);
  });

  test("does not depend on the order of the input", () => {
    const reversed = {
      ...REPORT,
      repositories: REPORT.repositories
        .map((entry) => ({
          ...entry,
          pullRequests: entry.pullRequests.toReversed(),
        }))
        .toReversed(),
    };

    expect(formatFleetReport(reversed)).toBe(formatFleetReport(REPORT));
  });

  test("leaves out empty sections", () => {
    const report = formatFleetReport({
      ...REPORT,
      archived: [],
      privateCount: 0,
      repositories: [repository("owner/a")],
    });

    expect(report).toBe(
      "Checked 1 repositories on 2026-12-21 against template-files `abcdef1`.\n\nNothing needs your attention."
    );
  });
});

describe("truncateBody", () => {
  test("cuts long reports at a line break", () => {
    const body = truncateBody("a line\n".repeat(20_000));

    expect(body.length).toBeLessThan(65_536);
    expect(body).toMatch(/a line\n\nThe rest is in the job summary/);
    expect(truncateBody("short")).toBe("short");
  });
});

describe("selectFailingWorkflows", () => {
  test("uses the latest finished run of every workflow", () => {
    const runs = [
      workflowRun({ conclusion: "", status: "in_progress" }),
      workflowRun(),
      workflowRun({ conclusion: "success" }),
      workflowRun({ conclusion: "success", workflowName: "Fixed" }),
      workflowRun({ workflowName: "Fixed" }),
      workflowRun({ event: "pull_request", workflowName: "Fork" }),
    ];

    expect(selectFailingWorkflows(runs, NOW)).toEqual([
      { age: 2, name: "CI", url: "https://example.com/run" },
    ]);
  });
});

describe("inspectRepository", () => {
  const [entry] = parseConfig({
    repositories: [{ name: "owner/a", preset: "plugin" }],
  });
  const fleetRepository = {
    defaultBranch: "main",
    deleteBranchOnMerge: true,
    isPrivate: false,
    name: "owner/a",
  };
  const branch = {
    commit: "tip",
    committedDate: "2026-01-01T00:00:00Z",
    pullRequests: [],
    unmergedCommits: 1,
  };

  function mockCommands(overrides: Record<string, string> = {}) {
    vi.mocked(run).mockImplementation((command, args) => {
      const call = [command, ...args].join(" ");
      const override = Object.keys(overrides).find((key) => call.includes(key));

      if (override) return overrides[override] ?? "";

      if (call.startsWith("gh run list"))
        return JSON.stringify([
          workflowRun(),
          workflowRun({ workflowName: "Deleted" }),
        ]);
      if (call.startsWith("gh workflow list"))
        return JSON.stringify([{ name: "CI" }]);
      if (call.startsWith("gh pr list")) {
        return JSON.stringify([
          {
            author: { login: "app/renovate" },
            createdAt: "2026-12-01T07:00:00Z",
            headRefName: "renovate/astro",
            number: 3,
            url: "https://example.com/3",
          },
        ]);
      }
      if (call.includes("template-files.json")) return LOCK;
      if (call.includes("packages/a/package.json"))
        return JSON.stringify({ name: "a", version: "1.1.0" });
      if (call.startsWith("gh api graphql --paginate")) {
        return [
          { ...branch, name: "wip" },
          { ...branch, name: "main" },
          { ...branch, name: "merged", unmergedCommits: 0 },
          {
            ...branch,
            name: "squashed",
            pullRequests: [{ headCommit: "tip", state: "MERGED" }],
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n");
      }
      if (call.startsWith("npm view"))
        return JSON.stringify({ latest: "1.0.0" });
      if (call.startsWith("gh api repos/owner/a/commits/main"))
        return "aaa 2026-12-19T07:00:00Z";
      if (call.startsWith("curl")) return "200";

      throw new Error(`Unexpected command: ${call}`);
    });
    vi.mocked(spawnSync).mockReturnValue({
      status: 0,
      stderr: "",
      stdout: "bbb\trefs/heads/main\n",
    } as never);
  }

  test("collects every check", () => {
    mockCommands();

    expect(
      inspectRepository(fleetRepository, {
        entry,
        isMirrored: true,
        now: NOW,
      })
    ).toEqual({
      errors: [],
      failingWorkflows: [
        { age: 2, name: "CI", url: "https://example.com/run" },
      ],
      isSynced: true,
      name: "owner/a",
      npm: { latest: "1.0.0", name: "a", version: "1.1.0" },
      pullRequests: [
        {
          age: 20,
          author: "app/renovate",
          branch: "renovate/astro",
          number: 3,
          url: "https://example.com/3",
        },
      ],
      staleBranches: [{ age: 354, name: "wip" }],
      tangled: { age: 2, github: "aaa", tangled: "bbb" },
      website: { status: "200", url: "https://a.netlify.app/" },
    });
  });

  test("ignores failed runs when no workflow is left", () => {
    mockCommands({ "gh workflow list": "" });

    const { errors, failingWorkflows } = inspectRepository(fleetRepository, {
      entry,
      isMirrored: false,
      now: NOW,
    });

    expect(errors).toEqual([]);
    expect(failingWorkflows).toEqual([]);
  });

  test("reports a website that can't be reached", () => {
    mockCommands();
    const runCommand = vi.mocked(run).getMockImplementation()!;
    vi.mocked(run).mockImplementation((command, args) => {
      if (command === "curl") throw new Error("Could not resolve host");

      return runCommand(command, args);
    });

    const { errors, website } = inspectRepository(fleetRepository, {
      entry,
      isMirrored: false,
      now: NOW,
    });

    expect(errors).toEqual([]);
    expect(website).toEqual({
      status: "unreachable",
      url: "https://a.netlify.app/",
    });
  });

  test("does not look up private packages on npm", () => {
    mockCommands({
      "packages/a/package.json": JSON.stringify({
        name: "a",
        private: true,
        version: "0.0.0",
      }),
    });

    const { errors, npm } = inspectRepository(fleetRepository, {
      entry,
      isMirrored: false,
      now: NOW,
    });

    expect(errors).toEqual([]);
    expect(npm).toBeUndefined();
    expect(
      vi.mocked(run).mock.calls.some(([command]) => command === "npm")
    ).toBe(false);
  });

  test("reports failing checks instead of throwing", () => {
    vi.mocked(run).mockImplementation(() => {
      throw new Error("HTTP 403\ndetails");
    });

    const { errors } = inspectRepository(fleetRepository, {
      entry: undefined,
      isMirrored: false,
      now: NOW,
    });

    expect(errors.map(({ check, message }) => `${check}: ${message}`)).toEqual([
      "CI: HTTP 403",
      "Pull requests: HTTP 403",
      "Branches: HTTP 403",
    ]);
  });
});

describe("upsertIssue", () => {
  const bot = { is_bot: true, login: "app/github-actions" };

  function upsert(issues: object[]) {
    vi.mocked(run).mockReturnValueOnce(JSON.stringify(issues));
    upsertIssue("owner/template-files", "BODY", { GH_TOKEN: "token" });

    return vi.mocked(run).mock.calls[1]?.[1].slice(0, 3);
  }

  test("edits the oldest report, also when it is closed", () => {
    expect(
      upsert([
        { author: bot, number: 9, title: "Fleet report" },
        { author: bot, number: 5, title: "Fleet report" },
        {
          author: { is_bot: false, login: "stranger" },
          number: 1,
          title: "Fleet report",
        },
      ])
    ).toEqual(["issue", "edit", "5"]);
    expect(vi.mocked(run).mock.calls[0]?.[1]).toContain("all");
  });

  test("creates the first report", () => {
    expect(upsert([{ author: bot, number: 2, title: "Other" }])).toEqual([
      "issue",
      "create",
      "--title",
    ]);
  });
});
