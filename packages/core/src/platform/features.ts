/**
 * Feature → capability requirements.
 *
 * `doctor` uses this table to explain why a feature is unavailable instead of
 * leaving the user with a silent no-op.
 */

import {
  resolveCapabilities,
  type PlatformCapabilities,
} from "./capabilities.js";
import type { RuntimeHostEvidence } from "./evidence.js";
import type { PlatformId } from "./ids.js";

export type FeatureId =
  | "context.sessionStart"
  | "context.subagent"
  | "context.workflowState"
  | "context.shellIdentity"
  | "task.branch"
  | "task.worktree"
  | "task.dispatchAdmission"
  | "crossRepo.task"
  | "rules.gate"
  | "coordinator.mode";

export interface FeatureStatus {
  id: FeatureId;
  available: boolean;
  reason?: string;
}

export interface FeatureStatusOptions {
  adapterId?: string | null;
  evidence?: RuntimeHostEvidence | null;
}

/**
 * Features whose dsh availability depends on a specific plugin event. The
 * reason names the event and the explicit install command so a missing plugin
 * is actionable rather than a silent no-op.
 */
const DSH_FEATURE_EVENTS: Partial<Record<FeatureId, string>> = {
  "context.sessionStart": "agent/pre-step",
  "context.workflowState": "agent/pre-step",
  "context.subagent": "tools/pre-execute",
  "context.shellIdentity": "shell/env",
};

export function featureStatus(
  platform: PlatformId,
  feature: FeatureId,
  options: FeatureStatusOptions = {},
): FeatureStatus {
  const capabilities = resolveCapabilities(
    platform,
    options.adapterId,
    options.evidence,
  );
  const reason = missingRequirement(
    capabilities,
    feature,
    platform,
    options.evidence ?? null,
  );
  return reason
    ? { id: feature, available: false, reason }
    : { id: feature, available: true };
}

function missingRequirement(
  capabilities: PlatformCapabilities,
  feature: FeatureId,
  platform: PlatformId,
  evidence: RuntimeHostEvidence | null,
): string | null {
  const behavior = capabilities.behavior;
  const environment = capabilities.environment;
  switch (feature) {
    case "context.sessionStart":
      return behavior.sessionStart.kind === "none"
        ? (pluginRequirement(platform, feature, evidence) ??
            `sessionStart: ${behavior.sessionStart.reason}`)
        : null;
    case "context.subagent":
      return behavior.subagentContext.kind === "none"
        ? (pluginRequirement(platform, feature, evidence) ??
            `subagentContext: ${behavior.subagentContext.reason}`)
        : null;
    case "context.workflowState":
      return behavior.workflowState.kind === "none"
        ? (pluginRequirement(platform, feature, evidence) ??
            `workflowState: ${behavior.workflowState.reason}`)
        : null;
    case "context.shellIdentity":
      return behavior.shellIdentity.kind === "none"
        ? (pluginRequirement(platform, feature, evidence) ??
            `shellIdentity: ${behavior.shellIdentity.reason}`)
        : null;
    case "task.branch":
      return environment.gitRepo === "unsupported"
        ? "gitRepo is unsupported for this environment"
        : null;
    case "task.worktree":
      if (environment.gitRepo === "unsupported") {
        return "gitRepo is unsupported for this environment";
      }
      return environment.symlinks === "unsupported"
        ? "symlinks are unsupported for this environment"
        : null;
    case "crossRepo.task":
      return environment.gitRemote === "unsupported"
        ? "gitRemote is unsupported for this environment"
        : null;
    case "task.dispatchAdmission":
      if (capabilities.hookPolicy !== "block") {
        return capabilities.hookPolicy === "inject"
          ? "hookPolicy: inject; the harness can add context but cannot block a dispatch (guard only)"
          : "hookPolicy: unknown; blocking is unverified and treated as inject (fail closed)";
      }
      return behavior.subagentContext.kind === "none"
        ? `subagentContext: ${behavior.subagentContext.reason}`
        : null;
    case "rules.gate":
      return capabilities.loopControl === "full"
        ? null
        : "requires loopControl: full";
    case "coordinator.mode": {
      const execution = capabilities.subagentExecution;
      const workspace = capabilities.subagentWorkspace;
      if (execution === "unknown" || workspace === "unknown") {
        return "subagent capabilities are unknown; Phase 0 verification is required";
      }
      if (execution !== "parallel" && execution !== "nested") {
        return `subagentExecution: ${execution}; coordinator requires parallel or nested`;
      }
      if (workspace !== "per-task") {
        return `subagentWorkspace: ${workspace}; use multi-session instead`;
      }
      return null;
    }
  }
}

function pluginRequirement(
  platform: PlatformId,
  feature: FeatureId,
  evidence: RuntimeHostEvidence | null,
): string | null {
  if (platform !== "dsh") return null;
  const event = DSH_FEATURE_EVENTS[feature];
  if (!event) return null;
  if (evidence?.events.includes(event)) {
    // The event is present but the overlay refused it (adapter or context
    // schema mismatch). Ask for a reinstall/repair instead of implying the
    // plugin advertises the feature.
    return `requires @phronia/dsh ${event}; evidence does not match the selected adapter — run \`phronia dsh install --profile <name>\``;
  }
  return `requires @phronia/dsh ${event}; run \`phronia dsh install --profile <name>\``;
}
