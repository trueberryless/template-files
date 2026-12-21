import semver from "semver";

type JsonObject = Record<string, unknown>;

/** Restores the repository's versions where merging a template fragment into a `package.json` would lower them. */
export function keepHigherVersions(
  ours: JsonObject,
  merged: JsonObject
): JsonObject {
  const result = { ...merged };

  for (const [key, value] of Object.entries(result)) {
    const current = ours[key];

    if (key === "packageManager") {
      if (typeof current === "string" && typeof value === "string") {
        result[key] = pickPackageManager(current, value);
      }
    } else if (isDependencyMap(key) && isRecord(current) && isRecord(value)) {
      result[key] = Object.fromEntries(
        Object.entries(value).map(([name, version]) => {
          const existing = current[name];

          return [
            name,
            typeof existing === "string" && typeof version === "string"
              ? pickVersion(existing, version)
              : version,
          ];
        })
      );
    }
  }

  return result;
}

/** Lists every dependency and package manager of a `package.json` whose version got lower. */
export function findDowngrades(before: JsonObject, after: JsonObject) {
  const downgrades: string[] = [];
  const compare = (label: string, from: unknown, to: unknown) => {
    if (typeof from !== "string" || typeof to !== "string" || from === to)
      return;

    const previous = getMinVersion(from);
    const next = getMinVersion(to);

    if (previous && (!next || semver.lt(next, previous))) {
      downgrades.push(`${label}: ${from} → ${to}`);
    }
  };

  compare(
    "packageManager",
    splitPackageManager(before["packageManager"])?.version,
    splitPackageManager(after["packageManager"])?.version
  );

  for (const [key, dependencies] of Object.entries(before)) {
    const next = after[key];
    if (!isDependencyMap(key) || !isRecord(dependencies) || !isRecord(next)) {
      continue;
    }

    for (const [name, version] of Object.entries(dependencies)) {
      compare(`${key}.${name}`, version, next[name]);
    }
  }

  return downgrades;
}

// Protocols like `workspace:` or `catalog:` are no semver ranges, so the repository's value always stays.
function pickVersion(ours: string, theirs: string) {
  const current = getMinVersion(ours);
  if (!current) return ours;

  const next = getMinVersion(theirs);

  return next && semver.gt(current, next) ? ours : theirs;
}

function pickPackageManager(ours: string, theirs: string) {
  const current = splitPackageManager(ours);
  const next = splitPackageManager(theirs);

  if (!current || !next || current.name !== next.name) return theirs;

  return pickVersion(current.version, next.version) === current.version
    ? ours
    : theirs;
}

function splitPackageManager(value: unknown) {
  if (typeof value !== "string") return;

  const [name, version] = value.split("@");

  return name && version ? { name, version } : undefined;
}

function getMinVersion(range: string) {
  return semver.validRange(range) === null ? null : semver.minVersion(range);
}

function isDependencyMap(key: string) {
  return /dependencies$/i.test(key);
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
