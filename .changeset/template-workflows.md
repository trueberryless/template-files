---
"template-files": patch
---

Fixes the `publish.yaml` template skipping a release when another changeset is pending: it now publishes whenever the `package.json` version is not on npm yet. The workflow templates also read the Node.js version from `.node-version`, pass `GITHUB_TOKEN` to the CI checks, pin every action to a commit and use fewer permissions, and `pnpm-workspace.yaml` excludes `@netlify/serverless-functions-api` from the trust policy.
