/**
 * dsh compatibility matrix.
 *
 * dsh is a developer preview. The plugin never guesses an adapter: it derives
 * one from the detected harness version and omits the override when the
 * version is unknown, letting core select its fail-closed fallback.
 */

import { createRequire } from "node:module";

export const PLUGIN_ID = "@phronia/dsh";
export const PLUGIN_API_VERSION = "1";
export const CONTEXT_SCHEMA_VERSION = 1 as const;
export const HOST_EVIDENCE_SCHEMA_VERSION = 1 as const;
export const DSH_PLATFORM_ID = "dsh" as const;

export const DSH_EVENT_AGENT_PRE_STEP = "agent/pre-step" as const;
export const DSH_EVENT_TOOLS_PRE_EXECUTE = "tools/pre-execute" as const;
export const DSH_EVENT_SUBAGENT_END = "subagent/end" as const;
export const DSH_EVENT_SHELL_ENV = "shell/env" as const;
export const DSH_EVENT_COMMANDS = "commands" as const;
/**
 * Evidence label for the `phronia_dispatch` tool registration. This is a
 * plugin-owned capability fact, not a host event; the ledger listener is
 * proven by the real `subagent/end` event in the same record.
 */
export const DSH_EVIDENCE_DISPATCH_TOOL = "tool/phronia_dispatch" as const;

/**
 * Native subagent tool name(s). This mirrors the `toolNames.subagent` entry in
 * the core dsh adapter shard; the plugin never imports `@phronia/core` at
 * runtime, so the list is declared here and can be overridden by plugin
 * configuration when a host renames the tool.
 */
export const DSH_SUBAGENT_TOOL_NAMES: readonly string[] = ["subagent"];

export type SubagentBackground = "supported" | "foreground-only" | "unknown";

export interface DshAdapterShard {
  readonly adapterId: string;
  readonly harnessRange: string;
  /** Lowest accepted version; keeps prereleases below the verified cut out. */
  readonly minVersion: string;
  readonly minMinor: number;
  readonly maxMinorExclusive: number;
}

/**
 * Verified generations. Every shard names an explicit lower bound so a
 * prerelease older than the tested contract cannot inherit a newer shard.
 */
export const DSH_ADAPTER_SHARDS: readonly DshAdapterShard[] = [
  {
    adapterId: "dsh@v1",
    harnessRange: ">=0.1.0-rc.6 <0.2.0-0",
    minVersion: "0.1.0-rc.6",
    minMinor: 1,
    maxMinorExclusive: 2,
  },
  {
    adapterId: "dsh@v2",
    harnessRange: ">=0.2.0-rc.1 <0.3.0-0",
    minVersion: "0.2.0-rc.1",
    minMinor: 2,
    maxMinorExclusive: 3,
  },
  {
    adapterId: "dsh@v3",
    harnessRange: ">=0.4.0-rc.2 <0.5.0-0",
    minVersion: "0.4.0-rc.2",
    minMinor: 4,
    maxMinorExclusive: 5,
  },
];

export interface DshSemver {
  major: number;
  minor: number;
  patch: number;
  /** Prerelease identifier without the leading hyphen, e.g. `alpha.2`. */
  prerelease?: string;
}

export function parseDshVersion(version: string | null | undefined): DshSemver | null {
  if (typeof version !== "string") return null;
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(version);
  if (!match) return null;
  const prerelease = match[4];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    ...(prerelease ? { prerelease } : {}),
  };
}

/**
 * Map a harness version to a shard. Unknown or out-of-range versions return
 * `null` so core keeps the platform fallback and never silently reuses a
 * shard outside its declared range.
 */
export function adapterIdForHarnessVersion(
  version: string | null | undefined,
): string | null {
  const parsed = parseDshVersion(version);
  if (parsed?.major !== 0) return null;
  const shard = DSH_ADAPTER_SHARDS.find(
    (entry) =>
      parsed.minor >= entry.minMinor &&
      parsed.minor < entry.maxMinorExclusive &&
      satisfiesLowerBound(parsed, entry.minVersion),
  );
  return shard?.adapterId ?? null;
}

// Environment probing lives in `host-version.ts`; this module stays a pure
// compatibility matrix so version parsing and adapter mapping are testable
// without a host installation.

/**
 * Data-driven background-dispatch matrix.
 *
 * Each row declares a version window and the background mode it proves. The
 * lookup walks the table; adding a verified host version is a data change, not
 * a new branch. A version covered by no row fails closed to `unknown`, so the
 * workflow dispatches foreground.
 *
 * - `0.1.x` and `0.2.0.x` ship `run_in_background` -> `supported`.
 * - `0.2.1-alpha.2` removed it; later 0.2.x releases use a different
 *   notification/yield path this plugin does not drive -> `foreground-only`.
 *
 * The removals are synced with `docs/research/dsh-host-surface.md`; no host
 * binary is probed here because the plugin cannot run `dsh --version`.
 */
export interface BackgroundMatrixRow {
  readonly minMinor: number;
  readonly maxMinorExclusive: number;
  /** Optional prerelease-aware lower bound for a newly verified range. */
  readonly minVersion?: string;
  /** First patch in the minor that is foreground-only; absent = whole minor. */
  readonly foregroundFromPatch?: number;
  readonly background: SubagentBackground;
}

export const DSH_BACKGROUND_MATRIX: readonly BackgroundMatrixRow[] = [
  {
    minMinor: 1,
    maxMinorExclusive: 2,
    background: "supported",
  },
  {
    minMinor: 2,
    maxMinorExclusive: 3,
    foregroundFromPatch: 1,
    background: "supported",
  },
  {
    minMinor: 2,
    maxMinorExclusive: 3,
    foregroundFromPatch: 1,
    background: "foreground-only",
  },
  {
    minMinor: 4,
    maxMinorExclusive: 5,
    minVersion: "0.4.0-rc.2",
    background: "supported",
  },
];

/**
 * Resolve background support from the harness version using the matrix above.
 * A version outside every row (including a non-zero major) is `unknown`.
 */
export function subagentBackgroundForVersion(
  version: string | null | undefined,
): SubagentBackground {
  const parsed = parseDshVersion(version);
  if (parsed?.major !== 0) return "unknown";
  const row = DSH_BACKGROUND_MATRIX.find((entry) => {
    if (parsed.minor < entry.minMinor || parsed.minor >= entry.maxMinorExclusive) {
      return false;
    }
    if (
      entry.minVersion !== undefined &&
      !satisfiesLowerBound(parsed, entry.minVersion)
    ) {
      return false;
    }
    if (entry.foregroundFromPatch === undefined) return true;
    // A row either covers the patches before the cutoff (supported) or the
    // cutoff and later (foreground-only); it never claims both.
    return entry.background === "supported"
      ? parsed.patch < entry.foregroundFromPatch
      : parsed.patch >= entry.foregroundFromPatch;
  });
  return row?.background ?? "unknown";
}

/**
 * DSH 0.4 command handlers return a structured CommandResult envelope instead
 * of a bare string. Keep this behind the generation lookup so v1/v2 callers
 * receive exactly what their command registry expects.
 */
export function usesCommandResultEnvelope(
  version: string | null | undefined,
): boolean {
  return adapterIdForHarnessVersion(version) === "dsh@v3";
}

/** Compare two parsed DSH versions using SemVer prerelease ordering. */
export function compareDshVersions(a: DshSemver, b: DshSemver): number {
  for (const key of ["major", "minor", "patch"] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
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
    if (ln && rn) return Number(l) < Number(r) ? -1 : 1;
    if (ln !== rn) return ln ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

function satisfiesLowerBound(version: DshSemver, minimum: string): boolean {
  const floor = parseDshVersion(minimum);
  return floor !== null && compareDshVersions(version, floor) >= 0;
}

let cachedVersion: string | null = null;

/** Plugin version, read from the published package manifest. */
export function pluginVersion(): string {
  if (cachedVersion) return cachedVersion;
  try {
    const require = createRequire(import.meta.url);
    const manifest = require("../package.json") as { version?: unknown };
    cachedVersion =
      typeof manifest.version === "string" && manifest.version.length > 0
        ? manifest.version
        : "0.0.0";
  } catch {
    cachedVersion = "0.0.0";
  }
  return cachedVersion;
}
