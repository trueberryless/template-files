import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";

import { createAgentsBlock, replaceAgentsBlock } from "./agents.ts";
import { adaptCiWorkflow, readProject } from "./ci.ts";
import {
  addMissingLines,
  mergeJsonText,
  mergeYamlText,
  pruneYamlList,
  replaceSection,
  stringifyYaml,
} from "./content.ts";
import type { Format } from "./formatter.ts";
import { mergeTextFiles } from "./git.ts";
import { getExtraIgnorePatterns, removePrettier } from "./prettier.ts";
import { renderTemplate } from "./props.ts";
import { type FileKind, mergeValues } from "./three-way-values.ts";
import { type MergeResult, mergeSyncedFile } from "./three-way.ts";
import { replaceTsx } from "./tsx.ts";
import type { Operation, Props } from "./types.ts";
import { keepHigherVersions } from "./versions.ts";

export interface SyncContext {
  /** The hash of each target as the lock file recorded it at the last sync. */
  baseHashes: Record<string, string>;
  /** Formats content the way the repository's formatter would, so the next format run leaves it alone. */
  format?: Format;
  /** Renders a template source as it was at the last sync. */
  renderBase: (source: string, props: Props) => string | undefined;
}

export interface OperationResult {
  /** Key paths of a JSON or YAML target where the repository's value stayed although the template changed it. */
  keyConflicts?: string[];
  merge?: MergeResult;
  /** What the template-files side of the target is now, recorded in the lock file as the next sync's base. */
  theirs?: string;
}

export function applyOperation(
  operation: Operation,
  templatesPath: string,
  targetPath: string,
  context?: SyncContext
): OperationResult {
  const target = join(targetPath, operation.target);

  const format = (content: string) =>
    context?.format?.(content, operation.target) ?? content;

  if (operation.type === "delete") {
    rmSync(target, { force: true });
    return {};
  }

  if (operation.type === "prune-yaml-list") {
    if (existsSync(target)) {
      const content = readFileSync(target, "utf8");
      const pruned = pruneYamlList(content, operation.key);
      if (pruned !== content) writeFileSync(target, format(pruned));
    }
    return {};
  }

  if (operation.type === "remove-prettier") {
    if (existsSync(target)) {
      const content = readFileSync(target, "utf8");
      const removed = removePrettier(content);
      if (removed !== content) writeFileSync(target, removed);
    }
    return {};
  }

  if (operation.type === "replace-tsx") {
    if (existsSync(target)) {
      const content = readFileSync(target, "utf8");
      const replaced = replaceTsx(content, targetPath);
      if (replaced !== content) writeFileSync(target, replaced);
    }
    return {};
  }

  if (operation.type === "agents") {
    const manifestPath = join(targetPath, operation.source);
    if (!existsSync(manifestPath)) return {};

    const block = createAgentsBlock(readFileSync(manifestPath, "utf8"));
    const content = existsSync(target)
      ? readFileSync(target, "utf8")
      : undefined;
    const replaced = replaceAgentsBlock(content, block && format(block));

    if (replaced !== undefined && replaced !== content) {
      writeFileSync(target, replaced);
    }
    return {};
  }

  if (operation.type === "move-ignore-patterns") {
    const ignorePath = join(targetPath, operation.source);

    if (existsSync(ignorePath) && existsSync(target)) {
      const patterns = getExtraIgnorePatterns(
        readFileSync(ignorePath, "utf8"),
        readFileSync(join(templatesPath, operation.source), "utf8")
      );

      if (patterns.length > 0) {
        const config = JSON.parse(readFileSync(target, "utf8")) as {
          ignorePatterns?: string[];
        };
        config.ignorePatterns = [
          ...new Set([...(config.ignorePatterns ?? []), ...patterns]),
        ];
        writeFileSync(
          target,
          format(`${JSON.stringify(config, undefined, 2)}\n`)
        );
      }
    }
    return {};
  }

  const template = renderTemplate(
    readFileSync(join(templatesPath, operation.source), "utf8"),
    operation.props
  );
  const existing = existsSync(target)
    ? readFileSync(target, "utf8")
    : undefined;

  mkdirSync(dirname(target), { recursive: true });

  if (operation.type === "ci") {
    const adapted = adaptCiWorkflow(
      template,
      readProject(targetPath),
      operation.fullHistory
    );

    if (adapted === undefined) {
      // Only remove a workflow an earlier sync wrote, never one the repository added itself.
      if (context?.baseHashes[operation.target])
        rmSync(target, { force: true });
      return {};
    }

    const content = format(adapted);

    writeFileSync(target, content);
    return { theirs: content };
  }

  if (operation.type === "copy" && context) {
    const theirs = format(template);
    const merge = mergeSyncedFile(
      {
        baseHash: context.baseHashes[operation.target],
        getBase: () => {
          const base = context.renderBase(operation.source, operation.props);

          return base === undefined ? undefined : format(base);
        },
        ours: existing,
        theirs,
      },
      mergeTextFiles
    );

    writeFileSync(target, merge.content);
    return { merge, theirs };
  }

  if (
    (operation.type === "merge-json" || operation.type === "merge-yaml") &&
    existing !== undefined &&
    context
  ) {
    const base = context.renderBase(operation.source, operation.props);

    if (base !== undefined) {
      const kind: FileKind = operation.type === "merge-json" ? "json" : "yaml";
      const merged = mergeStructuredText(existing, base, template, kind);
      const { conflicts } = merged;
      const content = format(
        kind === "json"
          ? keepVersions(existing, merged.content)
          : merged.content
      );

      writeFileSync(target, content);
      return { keyConflicts: conflicts, theirs: content };
    }
  }

  let content = getContent(operation.type, existing, template);

  if (operation.type === "merge-json" && existing !== undefined) {
    content = keepVersions(existing, content);
  }

  if (operation.type === "merge-json" || operation.type === "merge-yaml") {
    content = format(content);
  }

  writeFileSync(target, content);
  return { theirs: content };
}

function keepVersions(ours: string, merged: string) {
  const value = keepHigherVersions(JSON.parse(ours), JSON.parse(merged));

  return `${JSON.stringify(value, undefined, 2)}\n`;
}

function mergeStructuredText(
  ours: string,
  base: string,
  theirs: string,
  kind: FileKind
) {
  const read = (text: string): unknown =>
    kind === "json" ? JSON.parse(text) : parse(text);
  const { conflicts, value } = mergeValues(
    read(ours),
    read(base),
    read(theirs),
    kind
  );
  const content =
    kind === "json"
      ? `${JSON.stringify(value, undefined, 2)}\n`
      : stringifyYaml(value, [ours, theirs]);

  return { conflicts, content };
}

function getContent(
  type: Exclude<
    Operation["type"],
    | "agents"
    | "ci"
    | "delete"
    | "move-ignore-patterns"
    | "prune-yaml-list"
    | "remove-prettier"
    | "replace-tsx"
  >,
  existing: string | undefined,
  template: string
) {
  switch (type) {
    case "copy": {
      return template;
    }
    case "merge-json": {
      return mergeJsonText(existing, template);
    }
    case "merge-yaml": {
      return mergeYamlText(existing, template);
    }
    case "add-missing-lines": {
      return addMissingLines(existing, template);
    }
    case "replace-license": {
      return replaceSection(existing, template, "License");
    }
  }
}
