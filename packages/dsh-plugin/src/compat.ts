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
export const DSH_EVENT_SHELL_ENV = "shell/env" as const;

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
}

export function parseDshVersion(version: string | null | undefined): DshSemver | null {
  if (typeof version !== "string") return null;
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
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
