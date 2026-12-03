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
  readonly minMinor: number;
  readonly maxMinorExclusive: number;
}

/**
 * The two supported generations. Phase 1 only emits the two events below, so
 * the shards differ solely by the harness minor range they cover.
 */
export const DSH_ADAPTER_SHARDS: readonly DshAdapterShard[] = [
  {
    adapterId: "dsh@v1",
    harnessRange: ">=0.1.0-rc.6 <0.2.0",
    minMinor: 1,
    maxMinorExclusive: 2,
  },
  {
    adapterId: "dsh@v2",
    harnessRange: ">=0.2.0-rc.1 <0.3.0",
    minMinor: 2,
    maxMinorExclusive: 3,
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
      parsed.minor >= entry.minMinor && parsed.minor < entry.maxMinorExclusive,
  );
  return shard?.adapterId ?? null;
}

/**
 * Resolve the harness version from the explicit plugin configuration only.
 *
 * No dsh version environment variable has been verified. `doctor` obtains the
 * real version through the project-side `dsh --version` probe; the plugin must
 * not invent an env name by analogy (the session-identity audit forbids it).
 * An absent override is `null`, which records `dsh@unknown` and makes core
 * fail closed.
 */
export function detectHarnessVersion(
  override?: string | null,
): string | null {
  if (typeof override !== "string") return null;
  const trimmed = override.trim();
  return trimmed.length > 0 ? trimmed : null;
}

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
    if (entry.foregroundFromPatch === undefined) return true;
    // A row either covers the patches before the cutoff (supported) or the
    // cutoff and later (foreground-only); it never claims both.
    return entry.background === "supported"
      ? parsed.patch < entry.foregroundFromPatch
      : parsed.patch >= entry.foregroundFromPatch;
  });
  return row?.background ?? "unknown";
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
