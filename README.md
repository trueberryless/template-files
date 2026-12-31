# `template-files`

Provide single point of truth for template files.

## How it works

Every repository listed in [`repositories.json`](./repositories.json) receives the files of its **preset** from [`templates/`](./templates). The sync opens (or updates) one `update-template-files` pull request per repository.

| Preset      | For                                                                  |
| ----------- | -------------------------------------------------------------------- |
| `site`      | A single package at the repository root                              |
| `plugin`    | A pnpm workspace with `docs/` and `packages/<package>/` and changesets |
| `tooling`   | Internal tooling repositories like this one                          |

A repository entry only needs `name` and `preset`. Everything else is optional:

| Property        | Default                          | Meaning                                                    |
| --------------- | -------------------------------- | ---------------------------------------------------------- |
| `package`       | the repository name              | npm package name, may be scoped                            |
| `homepage`      | `https://<repository>.netlify.app/` | `homepage` in every synced `package.json`               |
| `branch`        | `main`                           | Default branch                                             |
| `ci` | `false` | Also add the oxlint config and the `lint`, `knip`, `format` and test scripts, with oxlint, knip, Vitest and Playwright as dev dependencies |
| `skip`          | `[]`                             | Template targets or sources to leave alone, e.g. `.prettierrc` |
| `formatter`     | `oxfmt`                          | `prettier` syncs the Prettier config, workflow and scripts instead of oxfmt's |
| `fullHistory`   | `false`                          | Check out the full git history in the CI jobs that build, e.g. for Lunaria |

Templates use `<%= property %>` placeholders. Besides the properties above, `owner`, `repositoryName`, `repositoryUrl`, `packageDirectory` and `branchName` are available, so moving a repository to another account only requires changing its `name`.

Every repository also gets the CI workflow from [`ci.yaml`](./templates/.github/workflows/ci.yaml), trimmed to what the repository can actually run. Steps that call a `package.json` script the repository doesn't have are left out, and a job with nothing left to run is removed. The end-to-end job only stays when there is a Playwright config, and the test job runs `pnpm test` when there is no `test:coverage` script. A repository without any of these scripts gets no CI workflow, and a workflow an earlier sync added is removed again. On pull requests, the test job of a repository that uses Vitest only runs the tests affected by the change, and falls back to the full suite when anything but source files changed or no test is selected. A repository whose tests build fixture sites always runs the full suite, because Vitest can't tell which tests such a build affects. Pushes and the weekly run always test everything with coverage. Because the workflow is trimmed after all other files are synced, the scripts that the `ci` option adds already count.

Each sync also writes `.github/template-files.json` into the repository. It records the template-files commit the sync ran on and, for every synced file, a hash of what the template produced. The next sync uses it for **copy** targets to tell your own changes apart from an outdated file: a file you changed since the last sync stays as it is, and if the template changed too, the two changes are merged. When they touch the same lines, your version stays and the pull request lists the template's changes under "Not applied", so you can apply them by hand. In a repository without the lock file, copied files are overwritten, and the [three-way sync](./docs/three-way-sync.md) document explains the details.

A repository that still uses Prettier is moved to oxfmt by its next sync: the Prettier packages and config are removed, scripts that ran Prettier run oxfmt, and patterns the repository added to `.prettierignore` move to `ignorePatterns` in `.oxfmtrc.json`. The autofix.ci workflow then formats the pull request. Plugins also get the oxlint config and a `lint` script.

Files are synced in one of these ways:

- **copy**: the file is replaced, unless the repository changed it since the last sync (see above).
- **merge-json**: the template is deep-merged into the existing file and its values win (`package.json`), except that dependency and `packageManager` versions are never lowered. With a lock file, keys you changed since the last sync stay, see the [three-way sync](./docs/three-way-sync.md).
- **merge-yaml**: the template provides defaults, existing values win, lists are unioned and comments stay (`pnpm-workspace.yaml`). With a lock file, values the template changed reach keys you left as they were.
- **add-missing-lines**: missing patterns are appended, existing lines are kept (`.gitignore`, `.prettierignore`).
- **agents**: a managed block in `AGENTS.md` lists the check commands from the repository's `package.json` scripts. The file is created when it is missing, and the text around the block is never touched.
- **replace-license**: only the `## License` section of a README is replaced.
- **prune-yaml-list**: version-pinned entries (`name@1.2.3`) are removed from `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`, name patterns stay.
- **remove-prettier**: the Prettier packages are removed from `package.json` and its scripts run oxfmt instead.
- **move-ignore-patterns**: patterns a repository added to `.prettierignore` are added to `.oxfmtrc.json`.
- **replace-tsx**: `package.json` scripts that run a file with tsx or ts-node run it with `node`, and the runner is removed. It stays when something else uses it, or when a file isn't an ES module, imports anything but Node.js modules or uses syntax that type stripping doesn't support, like enums, namespaces and decorators.
- **delete**: obsolete files are removed, including `.nvmrc`, which `.node-version` replaces, and `.github/FUNDING.yml` and `.github/FUNDING.yaml`, which the account-level `.github` repository provides.

The template side of every file is run through the repository's own Prettier, oxfmt or Vite+ before it is merged and hashed, so formatting it doesn't undo the next sync.

Every repository gets [`.node-version`](./templates/.node-version), the single place its workflows read the Node version from.

`pnpm sync:dry` applies every repository's sync to a temporary copy without pushing, lists the changed files and fails on any version downgrade. It copies the clones in `REPOSITORIES_DIR` without touching them and clones the others from GitHub. `--apply-dir <dir>` keeps the copies, and `--check` also installs each copy and runs its `check`, `lint`, `test` and `build` scripts.

### Release pull requests

The publish workflow of a plugin opens its release pull request as the GitHub App, because GitHub holds back the checks of pull requests that the default token opens. Every plugin therefore needs the `BOT_APP_ID` and `BOT_PRIVATE_KEY` secrets before its first sync:

```bash
gh secret set BOT_APP_ID --repo <owner/name> --body <app-id>
gh secret set BOT_PRIVATE_KEY --repo <owner/name> < <private-key>.pem
```

Before it publishes a new version to npm, the workflow runs the CI workflow of the repository.

## Workflows

1. A push to `main` with a changeset opens or updates the release pull request.
2. Merging the release pull request syncs every repository and publishes a GitHub release.
3. Every Monday, dependency updates that came without a changeset get one, so they show up in the release pull request.

| Workflow                                                           | Trigger                                                   | What it does                                                                                                                                                              |
| ------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Update Template Files Across Repos](./.github/workflows/sync.yaml) | a change to `.changeset/`, `templates/`, `sync/`, `repositories.json` or `package.json` on `main`, or by hand | Opens or updates the release pull request. When that is merged, or when started by hand, it also syncs every repository, writes a report and publishes a GitHub release for a new version. A merged release only syncs while the repository variable `SYNC_ENABLED` is `true` |
| [Weekly changeset](./.github/workflows/weekly-changeset.yaml) | every Monday, or by hand | Commits a patch changeset to `main` when files changed since the last release and no changeset is pending |
| [Sync one repository](./.github/workflows/sync-repository.yaml)    | by hand, with the repository (`owner/name`)               | Syncs a single repository again, for example after a merge conflict. The pull request is recreated from the current default branch                                    |
| [Merge sync pull requests](./.github/workflows/merge-sync-prs.yaml) | every day, after a sync, or by hand, optionally as a dry run and with a merge method | Squash-merges every open sync pull request that is mergeable, has a passing check named `CI` and no failing or running ones, and lists why the others were skipped. After a sync, it merges each one as soon as its checks pass and stops waiting after half an hour                                       |
| [Sync labels](./.github/workflows/sync-labels.yaml) | a change to `labels.json` on `main`, every Monday, or by hand | Applies `labels.json` to every repository of the owner that is neither archived nor a fork. See [Labels](#labels) |
| [Sync settings](./.github/workflows/sync-settings.yaml) | every Monday, or by hand, optionally as a dry run | Turns on "Automatically delete head branches" in every repository of the owner that is neither archived nor a fork |
| [Mirror to Tangled](./.github/workflows/mirror.yaml) | every hour, or by hand | Pushes the default branch and the tags of every public repository that exists on Tangled. See [Tangled mirror](#tangled-mirror) |
| [Fleet report](./.github/workflows/fleet-report.yaml) | every Monday, or by hand | Updates the "Fleet report" issue with everything that needs attention: pull requests from other people or older than 14 days, sync pull requests that didn't merge within two days, failing CI, websites that don't load, pending releases, stale branches, repositories that were never synced, mirrors that lag behind for a day and unpublished versions. Private repositories are left out |
| [Prune branches](./.github/workflows/prune-branches.yaml) | by hand, as a dry run unless you turn that off | Deletes branches older than 90 days that are merged or whose pull request is closed, except the ones of Renovate, changesets and the sync |

### Tangled mirror

Only public repositories that already exist on Tangled are mirrored, so import a repository there once by hand to opt it in. To leave one out, set `"mirror": false` in `repositories.json`, or add it to [`mirror-exclude.json`](./.github/mirror-exclude.json) when it isn't listed there. The mirror overwrites the default branch and the tags on Tangled, so exclude every repository whose primary home is Tangled.

The workflow pushes with the SSH key in the `TANGLED_KEY` secret and only trusts the host keys in `.github/tangled_known_hosts`.

## Labels

Labels are kept in sync too, and for more repositories than the files. [`labels.json`](./labels.json) defines the labels of every repository of the owner that is neither archived nor a fork, whether it is listed in `repositories.json` or not. The labels under `labels` go to all of them, and `repositories` adds labels that only a single repository needs, like the translation labels of `opendeck.space`.

The [Sync labels](./.github/workflows/sync-labels.yaml) workflow applies the file every Monday, after every change to it on `main`, and whenever you start it by hand. In each repository it creates the missing labels and updates the color and description of the existing ones. A label listed under `aliases`, such as GitHub's default `bug`, is renamed instead of being recreated, so your issues and pull requests keep it. If the alias and the new label both exist, the issues move over to the new label and the alias is deleted.

Every other label is deleted only when no issue or pull request uses it. The ones that are still in use stay and show up in the job summary, so you can decide whether to add them to `labels.json` or remove them by hand. Before you change `labels.json`, start the workflow with the dry-run option to see what it would do, or run `DRY_RUN=true pnpm labels` locally, which prints the same report with your own `gh` login.

## Commands

```shell
pnpm check     # typecheck the sync scripts
pnpm test      # unit tests
pnpm sync      # sync one repository, needs GH_TOKEN and REPOSITORY (owner/name)
pnpm labels    # sync the labels of every repository, needs GH_TOKEN or a gh login; OWNER, REPOSITORY and DRY_RUN=true are optional
pnpm run merge # merge the open sync pull requests, needs GH_TOKEN; OWNER, DRY_RUN=true, MERGE_METHOD and WAIT_MINUTES are optional
```

## License

Licensed under the MIT license, Copyright © trueberryless.

See [LICENSE](https://github.com/trueberryless/template-files/blob/main/LICENSE) for more information.

## Weekly loop

Read the Fleet report issue; review majors and 0.x minors; everything else merges itself.
