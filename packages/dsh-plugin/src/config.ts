/**
 * Plugin configuration.
 *
 * The plugin is a thin transport bridge: configuration only controls how it
 * finds the project, which CLI it spawns, and how much context it injects.
 * Workflow/task/spec decisions stay in `phronia context`.
 */

export interface DshPluginConfig {
  /** Disable the plugin without unloading it. Default: true. */
  enabled?: boolean;
  /** Explicit `phronia` CLI path. `PHRONIA_CLI_PATH` is checked next. */
  cliPath?: string;
  /** Marker directories that identify a project root. Default: `.phronia`. */
  projectMarkers?: string[];
  /** Maximum bytes of rendered context per injection. Default: 48 KiB. */
  maxBytes?: number;
  /**
   * Optional pre-flight skip keyword for the current user prompt.
   *
   * The core already owns `prompt_injection.skip_keyword`; leave this unset
   * unless the host needs to avoid spawning the CLI for a specific phrase.
   */
  skipKeyword?: string | null;
  /** CLI timeout in milliseconds. Default: 15000. */
  timeoutMs?: number;
  /**
   * Native subagent tool names. Default: `["subagent"]` (mirrors the core dsh
   * adapter shard). Override only when a host profile renames the tool.
   */
  subagentToolNames?: string[];
  /**
   * Admission mapping for a policy deny. `block` (default) returns a hard
   * deny; `ask` requests approval instead. A host that cannot deny must use
   * `ask`, and evidence records whichever value is selected.
   */
  dispatchAdmission?: "block" | "ask";
  /**
   * Explicit harness version for the plugin evidence.
   *
   * Highest-precedence override for the host probes in `host-version.ts`.
   * Leave unset in normal use: the plugin reads
   * `@deepseek-ai/dsh-app-boot` / `@deepseek-ai/dsh` through dsh's package
   * lookup, module resolution, or an ancestor `node_modules` walk. Only when
   * all probes miss is the identity recorded as `dsh@unknown`.
   */
  harnessVersion?: string | null;
  /**
   * Registered `ctx.subagents` provider used by `phronia_dispatch`. The base
   * dsh profile registers `spawn` and `fork`; override only when a profile
   * renames the provider. An unavailable provider fails closed with a reason.
   */
  dispatchProvider?: string;
}

export interface ResolvedDshPluginConfig {
  enabled: boolean;
  cliPath: string | null;
  projectMarkers: readonly string[];
  maxBytes: number;
  skipKeyword: string | null;
  timeoutMs: number;
  subagentToolNames: readonly string[];
  dispatchAdmission: "block" | "ask";
  harnessVersion: string | null;
  dispatchProvider: string;
}

export const DEFAULT_MAX_BYTES = 48 * 1024;
export const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_PROJECT_MARKERS = [".phronia"] as const;

export function resolveConfig(
  config: DshPluginConfig | undefined,
): ResolvedDshPluginConfig {
  return {
    enabled: config?.enabled !== false,
    cliPath: nonEmpty(config?.cliPath),
    projectMarkers:
      config?.projectMarkers && config.projectMarkers.length > 0
        ? [...config.projectMarkers]
        : [...DEFAULT_PROJECT_MARKERS],
    maxBytes: positiveInteger(config?.maxBytes, DEFAULT_MAX_BYTES),
    skipKeyword: nonEmpty(config?.skipKeyword),
    timeoutMs: positiveInteger(config?.timeoutMs, DEFAULT_TIMEOUT_MS),
    subagentToolNames:
      config?.subagentToolNames && config.subagentToolNames.length > 0
        ? config.subagentToolNames
            .map((name) => name.trim().toLowerCase())
            .filter((name) => name.length > 0)
        : ["subagent"],
    dispatchAdmission:
      config?.dispatchAdmission === "ask" ? "ask" : "block",
    harnessVersion: nonEmpty(config?.harnessVersion),
    dispatchProvider: nonEmpty(config?.dispatchProvider) ?? "spawn",
  };
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
