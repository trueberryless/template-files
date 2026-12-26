import { appendFileSync } from "node:fs";

import { readFileAtCommit } from "./git.ts";

/** Whether the latest commit changed the version in `package.json`, which only a merged release pull request does. */
export function isReleaseCommit(directory: string) {
  const previous = readVersion(directory, "HEAD^");

  return previous !== undefined && previous !== readVersion(directory, "HEAD");
}

function readVersion(directory: string, commit: string) {
  const content = readFileAtCommit(directory, commit, "package.json");
  if (content === undefined) return undefined;

  return (JSON.parse(content) as { version?: string }).version;
}

if (import.meta.main) {
  const output = `released=${isReleaseCommit(process.cwd())}`;
  const outputPath = process.env["GITHUB_OUTPUT"];

  console.log(output);
  if (outputPath) appendFileSync(outputPath, `${output}\n`);
}
