/**
 * ZCode integration path selection.
 *
 * ZCode builds have flipped project-hook support more than once. Instead of
 * writing a hook config and assuming it runs, the path is a state machine:
 * project hooks when the build is known to support them, a thin self-owned
 * bridge when they are disabled, and pull-based skills when neither is
 * available. The handshake file is the only proof a path works.
 */

import type { HandshakeRecord } from "./manifest.js";
import { parseSemver, satisfiesRange } from "./semver.js";

export type ZcodePath =
  | { kind: "plugin"; pluginDir: string }
  | { kind: "project-hooks"; configPath: string }
  | { kind: "bridge"; bridgePath: string }
  | { kind: "prelude"; reason: string };

export type ZcodeBuildClass = "hooks-disabled" | "hooks-restored" | "unknown";

export interface ZcodeBuild {
  version: string | null;
  class: ZcodeBuildClass;
  source: "cli-probe" | "manifest" | "handshake" | "none";
  note?: string;
}

export interface ZcodePathState {
  selected: ZcodePath;
  build: ZcodeBuild;
  trust: "assumed" | "confirmed" | "unknown";
  reason: string;
  /** Whether this build loads project plugin dirs, drops them, or gates them. */
  pluginSupport: ZcodePluginSupport;
  pluginInstalled: boolean;
  /** True when the plugin is installed but the workspace has not trusted it. */
  pluginTrustRequired: boolean;
}

export type ZcodePluginSupport =
  | "project-plugin-auto"
  | "project-plugin-dropped"
  | "project-plugin-trust-required"
  | "unknown";

export const KNOWN_ZCODE_BUILDS = [
  {
    range: ">=3.7.0 <3.8.0",
    class: "hooks-disabled",
    note: "project hooks disabled by security policy",
  },
  {
    range: ">=3.8.0 <3.9.0",
    class: "hooks-restored",
    note: "hooks restored; requires manual trust in Settings → Hooks",
  },
] as const;

/**
 * Project plugin support is a separate axis from project hook support.
 *
 * ZCode 3.17.1–3.18.x silently dropped project `plugins.dirs`; 3.19.0 restored
 * them behind per-workspace trust. 3.17.0 is left unknown because the observed
 * regression starts at 3.17.1 and there is no evidence for the .0 build.
 */
export const KNOWN_ZCODE_PLUGIN_BUILDS = [
  {
    range: "<3.17.0",
    class: "project-plugin-auto",
    note: "project plugins.dirs load automatically",
  },
  {
    range: ">=3.17.1 <3.19.0",
    class: "project-plugin-dropped",
    note: "project plugins.dirs are silently dropped",
  },
  {
    range: ">=3.19.0",
    class: "project-plugin-trust-required",
    note: "project plugins load only after per-workspace trust",
  },
] as const;

export function classifyZcodeVersion(version: string | null): ZcodeBuildClass {
  if (!version || !parseSemver(version)) return "unknown";
  for (const build of KNOWN_ZCODE_BUILDS) {
    if (satisfiesRange(version, build.range)) return build.class;
  }
  return "unknown";
}

export function classifyZcodePluginSupport(
  version: string | null,
): ZcodePluginSupport {
  if (!version || !parseSemver(version)) return "unknown";
  for (const build of KNOWN_ZCODE_PLUGIN_BUILDS) {
    if (satisfiesRange(version, build.range)) return build.class;
  }
  return "unknown";
}

export function selectZcodePath(input: {
  version: string | null;
  versionSource?: ZcodeBuild["source"];
  pin?: "plugin" | "project-hooks" | "bridge" | "prelude" | null;
  handshake?: HandshakeRecord | null;
  bridgeInstalled?: boolean;
  pluginInstalled?: boolean;
  pluginDir?: string;
  configPath?: string;
  bridgePath?: string;
}): ZcodePathState {
  const build: ZcodeBuild = {
    version: input.version,
    class: classifyZcodeVersion(input.version),
    source: input.versionSource ?? (input.version ? "cli-probe" : "none"),
    note: KNOWN_ZCODE_BUILDS.find((entry) =>
      input.version ? satisfiesRange(input.version, entry.range) : false,
    )?.note,
  };
  const pluginSupport = classifyZcodePluginSupport(input.version);
  const pluginInstalled = Boolean(input.pluginInstalled);
  const handshakeFresh = Boolean(input.handshake?.at);
  const base = {
    build,
    pluginSupport,
    pluginInstalled,
    pluginTrustRequired: false,
  };

  if (input.pin === "prelude") {
    return {
      ...base,
      selected: { kind: "prelude", reason: "pinned: prelude" },
      trust: "unknown",
      reason: "pinned: prelude",
    };
  }
  if (input.pin === "bridge") {
    return {
      ...base,
      selected: { kind: "bridge", bridgePath: input.bridgePath ?? "" },
      trust: "unknown",
      reason: "pinned: bridge",
    };
  }
  if (input.pin === "project-hooks") {
    return {
      ...base,
      selected: {
        kind: "project-hooks",
        configPath: input.configPath ?? ".zcode/config.json",
      },
      trust: "assumed",
      reason: "pinned: project-hooks",
    };
  }
  if (input.pin === "plugin") {
    return {
      ...base,
      selected: {
        kind: "plugin",
        pluginDir: input.pluginDir ?? ".zcode/plugins/phronia",
      },
      trust: handshakeFresh ? "confirmed" : "assumed",
      reason: "pinned: plugin",
      pluginTrustRequired:
        pluginSupport === "project-plugin-trust-required" && !handshakeFresh,
    };
  }

  const pluginDropped =
    pluginInstalled && pluginSupport === "project-plugin-dropped";
  const droppedSuffix = pluginDropped
    ? "; project plugin ignored by ZCode 3.17.1-3.18.x"
    : "";

  if (
    pluginInstalled &&
    pluginSupport === "project-plugin-trust-required"
  ) {
    return {
      ...base,
      selected: {
        kind: "plugin",
        pluginDir: input.pluginDir ?? ".zcode/plugins/phronia",
      },
      trust: handshakeFresh ? "confirmed" : "assumed",
      reason: handshakeFresh
        ? "project plugin; handshake observed"
        : "project plugin installed; workspace trust required",
      pluginTrustRequired: !handshakeFresh,
    };
  }
  if (pluginInstalled && !pluginDropped) {
    return {
      ...base,
      selected: {
        kind: "plugin",
        pluginDir: input.pluginDir ?? ".zcode/plugins/phronia",
      },
      trust: handshakeFresh ? "confirmed" : "assumed",
      reason: handshakeFresh
        ? "project plugin; handshake observed"
        : "project plugin installed",
    };
  }

  if (handshakeFresh) {
    return {
      ...base,
      selected: {
        kind: "project-hooks",
        configPath: input.configPath ?? ".zcode/config.json",
      },
      trust: "confirmed",
      reason: `handshake observed${droppedSuffix}`,
    };
  }

  if (build.class === "hooks-disabled") {
    if (input.bridgeInstalled) {
      return {
        ...base,
        selected: { kind: "bridge", bridgePath: input.bridgePath ?? "" },
        trust: "unknown",
        reason: `build disables project hooks; using bridge${droppedSuffix}`,
      };
    }
    return {
      ...base,
      selected: {
        kind: "prelude",
        reason: "build disables project hooks and no bridge is installed",
      },
      trust: "unknown",
      reason: `hooks-disabled-no-bridge${droppedSuffix}`,
    };
  }

  if (build.class === "hooks-restored") {
    return {
      ...base,
      selected: {
        kind: "project-hooks",
        configPath: input.configPath ?? ".zcode/config.json",
      },
      trust: "assumed",
      reason: `hooks restored; manual trust required${droppedSuffix}`,
    };
  }

  // Unknown build: prefer project hooks, but only the handshake proves it.
  return {
    ...base,
    selected: {
      kind: "project-hooks",
      configPath: input.configPath ?? ".zcode/config.json",
    },
    trust: "unknown",
    reason: `build unknown; waiting for the first handshake${droppedSuffix}`,
  };
}

export function zcodePathLabel(path: ZcodePath): string {
  switch (path.kind) {
    case "plugin":
      return `plugin (${path.pluginDir})`;
    case "project-hooks":
      return `project-hooks (${path.configPath})`;
    case "bridge":
      return `bridge (${path.bridgePath || "not installed"})`;
    case "prelude":
      return `prelude (${path.reason})`;
  }
}

/**
 * Human-readable next steps for a project plugin that is present but not on
 * the active path. Kept pure so `doctor` and `zcode detect` cannot drift.
 */
export function zcodePluginGuidance(input: {
  pluginInstalled: boolean;
  pluginSupport: ZcodePluginSupport;
  pluginTrustRequired: boolean;
  trust: ZcodePathState["trust"];
}): string[] {
  if (!input.pluginInstalled) return [];
  if (input.pluginSupport === "project-plugin-dropped") {
    return [
      "This ZCode build ignores project plugins.dirs (3.17.1-3.18.x).",
      "Upgrade to ZCode >=3.19.0, or pin ZCode <=3.16.3 for automatic loading.",
    ];
  }
  if (
    input.pluginSupport === "project-plugin-trust-required" &&
    input.pluginTrustRequired
  ) {
    return [
      "Workspace plugin trust required: open ZCode Settings -> Plugins -> project view,",
      'trust "phronia", then start a new session.',
    ];
  }
  if (input.pluginSupport === "unknown" && input.trust !== "confirmed") {
    return [
      "If the plugin is not active, open ZCode Settings -> Plugins -> project view",
      "and check for an untrusted workspace plugin (ZCode 3.19+).",
    ];
  }
  return [];
}
