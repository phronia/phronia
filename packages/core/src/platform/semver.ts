/**
 * Minimal semantic-version parsing and range matching for harness detection.
 *
 * Only the ranges adapters declare are supported: comparators (`>=`, `>`,
 * `<=`, `<`, `=`), `^`, `~`, space-separated AND, `||` alternation, and
 * SemVer prerelease ordering. Ranges are written by us, not by users, so a
 * small parser is safer than a dependency.
 */

export interface Semver {
  major: number;
  minor: number;
  patch: number;
  /** Prerelease identifiers without the leading hyphen, when present. */
  prerelease?: string;
}

export function parseSemver(input: string): Semver | null {
  const match =
    /(?:^|[^\d])(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(input.trim());
  if (!match) return null;
  const prerelease = match[4];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    ...(prerelease ? { prerelease } : {}),
  };
}

export function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === undefined) return b.prerelease === undefined ? 0 : 1;
  if (b.prerelease === undefined) return -1;
  const left = a.prerelease.split(".");
  const right = b.prerelease.split(".");
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const l = left[index];
    const r = right[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const ln = /^\d+$/.test(l);
    const rn = /^\d+$/.test(r);
    if (ln && rn) return Number(l) - Number(r);
    if (ln !== rn) return ln ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

export function satisfiesRange(version: string, range: string): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const trimmed = range.trim();
  if (!trimmed || trimmed === "*") return true;
  return trimmed
    .split(/\s*\|\|\s*/)
    .some((branch) =>
      branch
        .trim()
        .split(/\s+/)
        .every((token) => matchesComparator(parsed, token)),
    );
}

function matchesComparator(version: Semver, token: string): boolean {
  const match = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(token);
  if (!match) return false;
  const operator = match[1] ?? "=";
  const target = parseSemver(match[2] ?? "");
  if (!target) return false;
  switch (operator) {
    case ">=":
      return compareSemver(version, target) >= 0;
    case ">":
      return compareSemver(version, target) > 0;
    case "<=":
      return compareSemver(version, target) <= 0;
    case "<":
      return compareSemver(version, target) < 0;
    case "=":
      return compareSemver(version, target) === 0;
    case "^":
      return (
        compareSemver(version, target) >= 0 &&
        version.major === target.major
      );
    case "~":
      return (
        compareSemver(version, target) >= 0 &&
        version.major === target.major &&
        version.minor === target.minor
      );
    default:
      return false;
  }
}
