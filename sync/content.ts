import { isDeepStrictEqual } from "node:util";
import {
  Document,
  type Node,
  type Pair,
  YAMLMap,
  YAMLSeq,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parse,
  parseDocument,
} from "yaml";

type JsonObject = Record<string, unknown>;

export function mergeDeep(base: JsonObject, override: JsonObject): JsonObject {
  const result: JsonObject = { ...base };

  for (const [key, value] of Object.entries(override)) {
    const current = result[key];

    result[key] =
      isRecord(current) && isRecord(value) ? mergeDeep(current, value) : value;
  }

  return result;
}

export function mergeJsonText(existing: string | undefined, template: string) {
  const merged = mergeDeep(
    existing ? (JSON.parse(existing) as JsonObject) : {},
    JSON.parse(template) as JsonObject
  );

  return `${JSON.stringify(merged, undefined, 2)}\n`;
}

export function mergeYamlText(existing: string | undefined, template: string) {
  const merged = mergeYamlDefaults(
    existing ? parse(existing) : {},
    parse(template)
  );

  return stringifyYaml(merged, [existing ?? "", template]);
}

/** Stringifies a merged value with the comments, blank lines and quotes of the texts it was merged from. */
export function stringifyYaml(value: unknown, texts: string[]) {
  const sources = texts.map((text) => parseDocument(text));
  const document = new Document();

  document.commentBefore =
    sources.find(({ commentBefore }) => commentBefore)?.commentBefore ?? null;
  document.comment = sources.find(({ comment }) => comment)?.comment ?? null;
  document.contents = buildNode(
    value,
    sources.map(({ contents }) => contents),
    document
  );

  return document.toString({ lineWidth: 0 });
}

function buildNode(
  value: unknown,
  candidates: unknown[],
  document: Document
): Node {
  const sources = candidates.filter(isNode);

  if (isRecord(value)) {
    const maps = sources.filter(isMap);
    const map = new YAMLMap(document.schema);
    map.comment = maps.find(({ comment }) => comment)?.comment ?? null;

    for (const source of maps) {
      moveCommentToFirst(source, source.items[0]?.key);
    }

    for (const [key, item] of Object.entries(value)) {
      const pairs = maps.flatMap((source): Pair[] =>
        source.items.filter((pair) => String(pair.key) === key)
      );
      const pair = document.createPair(key, null);

      if (pairs[0]) pair.key = pairs[0].key as typeof pair.key;
      pair.value = buildNode(
        item,
        pairs.map((source) => source.value),
        document
      ) as typeof pair.value;
      map.items.push(pair);
    }

    return map;
  }

  if (Array.isArray(value)) {
    const seqs = sources.filter(isSeq);
    const seq = new YAMLSeq(document.schema);
    seq.comment = seqs.find(({ comment }) => comment)?.comment ?? null;

    for (const source of seqs) moveCommentToFirst(source, source.items[0]);

    const items = seqs.flatMap((source) => source.items);

    seq.items = value.map((item) => {
      const index = items.findIndex(
        (source) => isScalar(source) && source.value === item
      );

      return buildNode(
        item,
        index === -1 ? [] : items.splice(index, 1),
        document
      );
    });
    return seq;
  }

  return (
    sources.find(
      (source) => isScalar(source) && isDeepStrictEqual(source.value, value)
    ) ?? document.createNode(value)
  );
}

/** The parser puts a comment above the first entry on the collection, where it would stay on top of any other first entry. */
function moveCommentToFirst(collection: Node, first: unknown) {
  if (collection.commentBefore && isScalar(first)) {
    first.commentBefore ??= collection.commentBefore;
  }
}

function mergeYamlDefaults(existing: unknown, defaults: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(defaults)) {
    return [
      ...defaults,
      ...existing.filter((item) => !defaults.includes(item)),
    ];
  }

  if (isRecord(existing) && isRecord(defaults)) {
    const result: JsonObject = { ...existing };

    for (const [key, value] of Object.entries(defaults)) {
      result[key] = mergeYamlDefaults(existing[key], value);
    }

    return result;
  }

  return existing ?? defaults;
}

/** Removes the version-pinned entries (`name@1.2.3`) of a list, keeping name patterns. */
export function pruneYamlList(text: string, key: string) {
  const document = parseDocument(text);
  const list = document.get(key);
  if (!isSeq(list)) return text;

  const kept = list.items.filter((item) => {
    const value = isScalar(item) ? item.value : item;

    return !(typeof value === "string" && /^@?[^@]+@\d/.test(value));
  });
  if (kept.length === list.items.length) return text;

  list.items = kept;
  if (kept.length === 0) document.delete(key);

  return document.toString({ lineWidth: 0 });
}

export function addMissingLines(
  existing: string | undefined,
  template: string
) {
  if (existing === undefined) {
    return template;
  }

  const existingLines = new Set(
    existing.split("\n").map((line) => line.trimEnd())
  );
  const additions: string[] = [];
  let pendingComment: string | undefined;

  for (const rawLine of template.split("\n")) {
    const line = rawLine.trimEnd();

    if (line === "") {
      continue;
    }

    if (line.startsWith("#")) {
      pendingComment = existingLines.has(line) ? undefined : line;
      continue;
    }

    if (existingLines.has(line)) {
      continue;
    }

    if (pendingComment) {
      additions.push("", pendingComment);
      existingLines.add(pendingComment);
      pendingComment = undefined;
    }

    additions.push(line);
    existingLines.add(line);
  }

  if (additions.length === 0) {
    return existing;
  }

  return `${existing.trimEnd()}\n${additions.join("\n")}\n`;
}

export function replaceSection(
  existing: string | undefined,
  template: string,
  heading: string
) {
  if (existing === undefined) {
    return template;
  }

  const section = extractSection(template, heading);

  if (section === undefined) {
    return existing;
  }

  const lines = existing.split("\n");
  const start = lines.findIndex((line) => isHeading(line, heading));

  if (start === -1) {
    return `${existing.trimEnd()}\n\n${section}\n`;
  }

  const nextHeading = lines.findIndex(
    (line, index) => index > start && /^#{1,2} /.test(line)
  );
  const end = nextHeading === -1 ? lines.length : nextHeading;
  const replaced = [
    ...lines.slice(0, start),
    ...section.split("\n"),
    "",
    ...lines.slice(end),
  ];

  return `${replaced.join("\n").trimEnd()}\n`;
}

function extractSection(markdown: string, heading: string) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => isHeading(line, heading));

  if (start === -1) {
    return;
  }

  const nextHeading = lines.findIndex(
    (line, index) => index > start && /^#{1,2} /.test(line)
  );

  return lines
    .slice(start, nextHeading === -1 ? lines.length : nextHeading)
    .join("\n")
    .trimEnd();
}

function isHeading(line: string, heading: string) {
  return line.trim() === `## ${heading}`;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
