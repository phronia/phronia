/**
 * Platform capability matrix.
 *
 * Replaces the old `agentCapable` / `hasHooks` / `hasPythonHooks` booleans.
 * Every platform declares all five runtime behaviours; `none` must carry a
 * reason. Environment capabilities and loop control are separate dimensions.
 */

import {
  hostEvidenceContextCompatible,
  type RuntimeHostEvidence,
} from "./evidence.js";
import { PLATFORM_IDS, type PlatformId } from "./ids.js";

export type Mechanism =
  | { kind: "hook"; event: string; detail?: string }
  | { kind: "plugin"; event: string; detail?: string }
  | { kind: "extension"; event: string; detail?: string }
  | { kind: "config"; detail?: string }
  | { kind: "prelude"; detail?: string }
  | { kind: "env-file"; detail?: string }
  | { kind: "tool-prefix"; detail?: string }
  | { kind: "native"; detail?: string }
  | { kind: "none"; reason: string };

export interface BehaviorBindings {
  sessionStart: Mechanism;
  subagentContext: Mechanism;
  workflowState: Mechanism;
  shellIdentity: Mechanism;
  agentDefinitions: Mechanism;
}

export type EnvCapability = "supported" | "degraded" | "unsupported";

export interface EnvironmentCapabilities {
  gitRepo: EnvCapability;
  gitRemote: EnvCapability;
  symlinks: EnvCapability;
}

export type LoopControl = "none" | "hooks" | "full";

/**
 * Sub-agent execution dimensions (design.md §22.1, W0 capability report).
 *
 * `unknown` is first-class: an unverified platform must fail closed, not be
 * silently treated as supporting coordinator mode.
 */
export type SubagentExecution =
  | "unknown"
  | "none"
  | "single"
  | "parallel"
  | "nested";

export type SubagentWorkspace = "unknown" | "none" | "inherited" | "per-task";

export type SubagentIdentity = "unknown" | "none" | "shared" | "isolated";

/**
 * Whether a pre-tool-use-equivalent hook can prevent the tool call.
 *
 * - `block`: verified to stop the action (deny/throw);
 * - `inject`: the harness can only add context, never stop the action;
 * - `unknown`: unverified; callers must fail closed (treat like `inject`).
 */
export type HookPolicy = "block" | "inject" | "unknown";

export interface SubagentCapabilities {
  readonly execution: SubagentExecution;
  readonly workspace: SubagentWorkspace;
  readonly identity: SubagentIdentity;
}

export interface PlatformCapabilities {
  behavior: BehaviorBindings;
  environment: EnvironmentCapabilities;
  loopControl: LoopControl;
  /** How many sub-agents a harness can run (W0). */
  subagentExecution: SubagentExecution;
  /** Whether each sub-agent can get its own cwd/worktree (W0). */
  subagentWorkspace: SubagentWorkspace;
  /** Whether sub-agents share the parent session identity (W0). */
  subagentIdentity: SubagentIdentity;
  /** Whether a dispatch hook can block the tool call (dispatch admission). */
  hookPolicy: HookPolicy;
  evidence: {
    verifiedAt: string;
    verifiedBy: string;
    notes?: string;
  };
}

type BasePlatformCapabilities = Omit<
  PlatformCapabilities,
  | "subagentExecution"
  | "subagentWorkspace"
  | "subagentIdentity"
  | "hookPolicy"
>;

/**
 * W0 values (`capability-report.md` §2, §7.2).
 *
 * - Claude Code: nested / per-task / shared (schema + docs; live run pending)
 * - Codex: parallel / inherited / isolated (docs + spawn.rs + config)
 * - ZCode: parallel / inherited / isolated (runtime-verified 3.16.3)
 * - `subagentContext.kind === "none"`: none / none / none
 * - everything else: unknown until Phase 0 verifies it
 */
const SUBAGENT_UNKNOWN: SubagentCapabilities = {
  execution: "unknown",
  workspace: "unknown",
  identity: "unknown",
};
const SUBAGENT_NONE: SubagentCapabilities = {
  execution: "none",
  workspace: "none",
  identity: "none",
};

export const SUBAGENT_CAPABILITIES: Record<PlatformId, SubagentCapabilities> = {
  "claude-code": { execution: "nested", workspace: "per-task", identity: "shared" },
  cursor: SUBAGENT_UNKNOWN,
  opencode: SUBAGENT_UNKNOWN,
  codex: { execution: "parallel", workspace: "inherited", identity: "isolated" },
  kilo: SUBAGENT_NONE,
  kiro: SUBAGENT_UNKNOWN,
  gemini: SUBAGENT_NONE,
  antigravity: SUBAGENT_NONE,
  devin: SUBAGENT_NONE,
  qoder: SUBAGENT_NONE,
  codebuddy: SUBAGENT_UNKNOWN,
  copilot: SUBAGENT_NONE,
  droid: SUBAGENT_UNKNOWN,
  dsh: { execution: "parallel", workspace: "inherited", identity: "isolated" },
  pi: SUBAGENT_UNKNOWN,
  reasonix: SUBAGENT_NONE,
  zcode: { execution: "parallel", workspace: "inherited", identity: "isolated" },
  trae: SUBAGENT_NONE,
  omp: SUBAGENT_UNKNOWN,
  grok: SUBAGENT_NONE,
  kimi: SUBAGENT_NONE,
  snow: SUBAGENT_UNKNOWN,
};

/**
 * Verified pre-tool block capability per platform (design.md §6.1).
 *
 * ZCode 3.16.3 was live-verified on 2026-10-28: a `permissionDecision: "deny"`
 * prevents the Agent call from creating a child session, and the deny is
 * delivered as the tool's error result. Platforms with no subagent surface at
 * all (`subagentContext.kind === "none"`) are `inject`: the dispatch hook is
 * unreachable, so rendering is fail-safe. Harnesses that do have a surface but
 * are unverified stay `unknown`, which callers treat like `inject`.
 */
export const HOOK_POLICY: Record<PlatformId, HookPolicy> = {
  "claude-code": "block",
  cursor: "unknown",
  opencode: "block",
  codex: "inject",
  kilo: "inject",
  kiro: "unknown",
  gemini: "inject",
  antigravity: "inject",
  devin: "inject",
  qoder: "inject",
  codebuddy: "unknown",
  copilot: "inject",
  droid: "unknown",
  dsh: "inject",
  pi: "unknown",
  reasonix: "inject",
  zcode: "block",
  trae: "inject",
  omp: "unknown",
  grok: "inject",
  kimi: "inject",
  snow: "unknown",
};

const hook = (event: string, detail?: string): Mechanism => ({ kind: "hook", event, detail });
const plugin = (event: string, detail?: string): Mechanism => ({ kind: "plugin", event, detail });
const extension = (event: string, detail?: string): Mechanism => ({
  kind: "extension",
  event,
  detail,
});
const config = (detail?: string): Mechanism => ({ kind: "config", detail });
const envFile = (detail?: string): Mechanism => ({ kind: "env-file", detail });
const toolPrefix = (detail?: string): Mechanism => ({ kind: "tool-prefix", detail });
const native = (detail?: string): Mechanism => ({ kind: "native", detail });
const none = (reason: string): Mechanism => ({ kind: "none", reason });

const ENV_OK: EnvironmentCapabilities = {
  gitRepo: "supported",
  gitRemote: "supported",
  symlinks: "supported",
};

const evidence = (notes: string): PlatformCapabilities["evidence"] => ({
  verifiedAt: "2026-10-21",
  verifiedBy: "B1 capability audit",
  notes,
});

const BASE_CAPABILITIES = {
  "claude-code": {
    behavior: {
      sessionStart: hook("SessionStart"),
      subagentContext: hook("PreToolUse:Task|Agent"),
      workflowState: hook("UserPromptSubmit"),
      shellIdentity: envFile("CLAUDE_ENV_FILE"),
      agentDefinitions: native(".claude/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("reference platform"),
  },
  cursor: {
    behavior: {
      sessionStart: hook("sessionStart"),
      subagentContext: hook("preToolUse:Task|Subagent"),
      workflowState: none("Cursor exposes no per-turn hook; pull-based continue is the fallback"),
      shellIdentity: hook("beforeShellExecution ticket"),
      agentDefinitions: native(".cursor/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("no UserPromptSubmit equivalent"),
  },
  opencode: {
    behavior: {
      sessionStart: plugin("experimental.chat.messages.transform"),
      subagentContext: plugin("tool.execute.before"),
      workflowState: plugin("experimental.chat.messages.transform"),
      shellIdentity: toolPrefix("TRELLIS_CONTEXT_ID command prefix"),
      agentDefinitions: native(".opencode/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("v1 plugin API; v2 shard pending"),
  },
  codex: {
    behavior: {
      sessionStart: none("Codex has no SessionStart hook; skills + developer_instructions are the floor"),
      subagentContext: hook("SubagentStart"),
      workflowState: hook("UserPromptSubmit", "inline breadcrumb variant"),
      shellIdentity: none("shell children do not inherit a session id"),
      agentDefinitions: native(".codex/agents TOML"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("inline dispatch mode uses -inline breadcrumbs"),
  },
  kilo: {
    behavior: {
      sessionStart: none("class-2 workflows/skills only"),
      subagentContext: none("no sub-agent surface"),
      workflowState: none("no per-turn hook"),
      shellIdentity: none("no hook bridge"),
      agentDefinitions: none("no agent definitions"),
    },
    environment: ENV_OK,
    loopControl: "none",
    evidence: evidence("skills-only host"),
  },
  kiro: {
    behavior: {
      sessionStart: hook("agentSpawn", "plain-text stdout"),
      subagentContext: hook("agentSpawn"),
      workflowState: hook("userPromptSubmit + IDE .kiro.hook"),
      shellIdentity: none("no shell identity bridge"),
      agentDefinitions: native(".kiro/agents JSON"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("Kiro consumes plain text, not JSON envelopes"),
  },
  gemini: {
    behavior: {
      sessionStart: hook("SessionStart"),
      subagentContext: none("class-2; no PreToolUse prompt mutation"),
      workflowState: hook("BeforeAgent"),
      shellIdentity: hook("BeforeTool ticket"),
      agentDefinitions: native(".gemini/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("sub-agent context is pull-based"),
  },
  antigravity: {
    behavior: {
      sessionStart: none("workflows and skills only"),
      subagentContext: none("no sub-agent surface"),
      workflowState: none("no per-turn hook"),
      shellIdentity: none("no hook bridge"),
      agentDefinitions: none("no agent definitions"),
    },
    environment: ENV_OK,
    loopControl: "none",
    evidence: evidence("workflow files only"),
  },
  devin: {
    behavior: {
      sessionStart: none("workflows and skills only"),
      subagentContext: none("no sub-agent prompt mutation"),
      workflowState: none("no per-turn hook"),
      shellIdentity: none("no hook bridge"),
      agentDefinitions: none("no agent definitions"),
    },
    environment: ENV_OK,
    loopControl: "none",
    evidence: evidence("pull-based workflows"),
  },
  qoder: {
    behavior: {
      sessionStart: hook("SessionStart"),
      subagentContext: none("class-2: no sub-agent prompt mutation surface"),
      workflowState: hook("UserPromptSubmit"),
      shellIdentity: hook("ticket"),
      agentDefinitions: native(".qoder/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("session hook + per-turn hook, no prompt mutation"),
  },
  codebuddy: {
    behavior: {
      sessionStart: hook("SessionStart"),
      subagentContext: hook("PreToolUse"),
      workflowState: hook("UserPromptSubmit"),
      shellIdentity: hook("ticket"),
      agentDefinitions: native(".codebuddy/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("class-1"),
  },
  copilot: {
    behavior: {
      sessionStart: hook("sessionStart"),
      subagentContext: none("class-2; no sub-agent prompt mutation"),
      workflowState: hook("userPromptSubmitted"),
      shellIdentity: none("no shell identity bridge"),
      agentDefinitions: native(".github/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("own session-start copy until B3 unification"),
  },
  droid: {
    behavior: {
      sessionStart: hook("SessionStart"),
      subagentContext: hook("PreToolUse"),
      workflowState: hook("UserPromptSubmit"),
      shellIdentity: hook("ticket"),
      agentDefinitions: native(".factory/droids"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("class-1"),
  },
  dsh: {
    behavior: {
      sessionStart: none("pull-based; default profiles have no hooks"),
      subagentContext: none("the loop itself injects context"),
      workflowState: none("loop owns the turn"),
      shellIdentity: none("loop owns the shell"),
      agentDefinitions: native("skills"),
    },
    environment: ENV_OK,
    loopControl: "full",
    evidence: {
      verifiedAt: "2026-12-02",
      verifiedBy: "dsh host-surface research",
      notes: "pull-based project assets; native sub-agent roles; plugin surface reserved",
    },
  },
  pi: {
    behavior: {
      sessionStart: extension("before_agent_start"),
      subagentContext: extension("tool_call"),
      workflowState: extension("before_agent_start"),
      shellIdentity: extension("tool_call prefix"),
      agentDefinitions: native(".pi/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("project-local TS extension"),
  },
  reasonix: {
    behavior: {
      sessionStart: none("skills-only"),
      subagentContext: none("no prompt mutation"),
      workflowState: none("no per-turn hook"),
      shellIdentity: none("no hook bridge"),
      agentDefinitions: native(".reasonix/agents"),
    },
    environment: ENV_OK,
    loopControl: "none",
    evidence: evidence("pull-based skills"),
  },
  zcode: {
    behavior: {
      sessionStart: plugin("via plugins.dirs"),
      subagentContext: hook("PreToolUse:Agent|Task"),
      workflowState: hook("UserPromptSubmit"),
      shellIdentity: hook("ticket"),
      agentDefinitions: native(".zcode/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: {
      verifiedAt: "2026-10-28",
      verifiedBy: "ADR-0015",
      notes: "project plugin + process hooks; project-hooks/bridge/prelude remain fallbacks",
    },
  },
  trae: {
    behavior: {
      sessionStart: hook("SessionStart"),
      subagentContext: none("class-2: no sub-agent prompt mutation surface"),
      workflowState: hook("UserPromptSubmit"),
      shellIdentity: hook("ticket"),
      agentDefinitions: native(".trae/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("no sub-agent prompt mutation"),
  },
  omp: {
    behavior: {
      sessionStart: extension("session start"),
      subagentContext: extension("tool hook"),
      workflowState: extension("turn start"),
      shellIdentity: extension("tool hook"),
      agentDefinitions: native(".omp/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("project-local extension"),
  },
  grok: {
    behavior: {
      sessionStart: none("hook stdout is not consumed by the model"),
      subagentContext: none("class-2: no sub-agent prompt mutation surface"),
      workflowState: none("hook stdout is not consumed"),
      shellIdentity: none("no hook bridge"),
      agentDefinitions: native(".grok/agents"),
    },
    environment: ENV_OK,
    loopControl: "none",
    evidence: evidence("Phase 0 verified 0.2.101"),
  },
  kimi: {
    behavior: {
      sessionStart: none("no project-level hook; user-level config.toml only"),
      subagentContext: none("class-2: no sub-agent prompt mutation surface"),
      workflowState: none("no per-turn hook"),
      shellIdentity: none("no hook bridge"),
      agentDefinitions: native(".kimi-code/agents"),
    },
    environment: ENV_OK,
    loopControl: "none",
    evidence: evidence("skills + custom sub-agents"),
  },
  snow: {
    behavior: {
      sessionStart: hook("SessionStart", "own hook"),
      subagentContext: hook("sub-agent hook"),
      workflowState: hook("UserPromptSubmit"),
      shellIdentity: none("no shell identity bridge"),
      agentDefinitions: native(".snow/agents"),
    },
    environment: ENV_OK,
    loopControl: "hooks",
    evidence: evidence("class-1; own context writer"),
  },
} satisfies Record<PlatformId, BasePlatformCapabilities>;

/**
 * The public matrix: every platform entry carries both the historical
 * behaviour bindings, the W0 sub-agent dimensions, and the dispatch-admission
 * hook policy. Keeping the merge in one place makes "new platform forgot a
 * dimension" a type error.
 */
export const CAPABILITIES: Record<PlatformId, PlatformCapabilities> = Object.fromEntries(
  PLATFORM_IDS.map((id) => {
    const subagent = SUBAGENT_CAPABILITIES[id];
    return [
      id,
      {
        ...BASE_CAPABILITIES[id],
        subagentExecution: subagent.execution,
        subagentWorkspace: subagent.workspace,
        subagentIdentity: subagent.identity,
        hookPolicy: HOOK_POLICY[id],
      },
    ];
  }),
) as Record<PlatformId, PlatformCapabilities>;

export interface MatrixViolation {
  platform: string;
  message: string;
}

/** Tool names a platform generation exposes for the three behaviours core
 * needs to recognise. Kept separate from `BehaviorBindings` so the context
 * handlers can normalize `bash`/`shell`, `task`/`subagent`, and the edit
 * family without hard-coding per-platform strings. */
export interface ToolNameProfile {
  shell: readonly string[];
  subagent: readonly string[];
  edit: readonly string[];
}

const DEFAULT_TOOL_NAMES: ToolNameProfile = {
  shell: ["bash", "shell"],
  subagent: ["task", "agent", "subagent"],
  edit: [
    "write",
    "edit",
    "multiedit",
    "multi_edit",
    "notebookedit",
    "notebook_edit",
    "applypatch",
    "apply_patch",
    "patch",
  ],
};

interface AdapterCapabilityOverride {
  behavior?: Partial<BehaviorBindings>;
  toolNames?: Partial<ToolNameProfile>;
  evidence?: PlatformCapabilities["evidence"];
}

/**
 * Per-generation overrides. A platform without an entry keeps its historical
 * profile, so adding a shard never changes the other twenty platforms.
 */
/**
 * dsh generation bindings. Phase 0 ships project assets only, so every
 * push/hook mechanism stays `none` with the matrix reason. Role skills and
 * native sub-agent dispatch do not change these bindings; a later plugin
 * overlay may upgrade them from runtime evidence.
 */
function dshBehaviorOverride(): Partial<BehaviorBindings> {
  return {
    sessionStart: none("pull-based; default profiles have no hooks"),
    subagentContext: none("the loop itself injects context"),
    workflowState: none("loop owns the turn"),
    shellIdentity: none("loop owns the shell"),
    agentDefinitions: native("skills"),
  };
}

const ADAPTER_CAPABILITY_OVERRIDES: Record<string, AdapterCapabilityOverride> = {
  "dsh@v1": {
    behavior: dshBehaviorOverride(),
    toolNames: {
      subagent: ["subagent"],
    },
    evidence: {
      verifiedAt: "2026-12-02",
      verifiedBy: "dsh host-surface research",
      notes: "plugin API 0.1.x; pull-based role skills; native sub-agent dispatch",
    },
  },
  "dsh@v2": {
    behavior: dshBehaviorOverride(),
    toolNames: {
      subagent: ["subagent"],
    },
    evidence: {
      verifiedAt: "2026-12-02",
      verifiedBy: "dsh host-surface research",
      notes: "plugin API 0.2.x; run_in_background removed at 0.2.1-alpha.2",
    },
  },
  "dsh@v3": {
    behavior: dshBehaviorOverride(),
    toolNames: {
      subagent: ["subagent"],
    },
    evidence: {
      verifiedAt: "2026-12-31",
      verifiedBy: "dsh 0.4.0-rc.2 source audit",
      notes:
        "plugin API 0.4.x; activation, structured commands, live workingDirectory; 0.4.0-rc.2+ only",
    },
  },
  "opencode@v2": {
    behavior: {
      sessionStart: plugin("session.hook context"),
      subagentContext: plugin("tool.hook execute.before"),
      workflowState: plugin("session.hook context"),
      shellIdentity: config("env OPENCODE_SESSION_ID"),
      agentDefinitions: native(".opencode/agents"),
    },
    toolNames: {
      shell: ["shell"],
      subagent: ["subagent"],
      edit: ["write", "edit", "patch"],
    },
    evidence: {
      verifiedAt: "2026-10-28",
      verifiedBy: "OpenCode v2 source audit",
      notes: "session context hook, shell env identity; v1 plugin API retained",
    },
  },
};

export interface AdapterCapabilityProfile extends PlatformCapabilities {
  toolNames: ToolNameProfile;
}

/**
 * Resolve the capability profile for a platform generation. Unknown or
 * omitted adapter ids return the platform's historical profile, which keeps
 * every pre-existing consumer working unchanged.
 */
export function capabilitiesFor(
  platform: PlatformId,
  adapterId?: string | null,
): AdapterCapabilityProfile {
  const base = CAPABILITIES[platform];
  const override = adapterId ? ADAPTER_CAPABILITY_OVERRIDES[adapterId] : undefined;
  return {
    ...base,
    behavior: { ...base.behavior, ...(override?.behavior ?? {}) },
    toolNames: { ...DEFAULT_TOOL_NAMES, ...(override?.toolNames ?? {}) },
    evidence: override?.evidence ?? base.evidence,
  };
}

/**
 * Wire sentinel a host plugin writes when it could not determine which
 * adapter it runs under. It is an absent identity claim, not an adapter id.
 */
export const DSH_UNKNOWN_ADAPTER_ID = "dsh@unknown" as const;

export function isUnknownDshAdapterId(
  adapterId: string | null | undefined,
): boolean {
  return adapterId === DSH_UNKNOWN_ADAPTER_ID;
}

/**
 * Apply runtime host-plugin evidence on top of the static profile.
 *
 * The static matrix is never mutated. Evidence upgrades a mechanism only when
 * it names the event the bridge actually registered, and only when it was
 * written against the context contract this core understands.
 *
 * Adapter identity and observed capability are separate facts:
 * - evidence written for a known, different adapter is ignored (fail closed);
 * - evidence that claims no adapter (`dsh@unknown`) still applies, because its
 *   events are runtime registrations, not a generation guess. A plugin that
 *   cannot name its host must not lose capabilities it demonstrably provides;
 * - `doctor` reports unknown identity separately instead of calling it drift.
 */
export function resolveCapabilities(
  platform: PlatformId,
  adapterId?: string | null,
  evidence?: RuntimeHostEvidence | null,
): AdapterCapabilityProfile {
  const profile = capabilitiesFor(platform, adapterId);
  if (!evidence) return profile;
  if (evidence.platform !== platform) return profile;
  if (
    adapterId &&
    evidence.adapterId !== adapterId &&
    !isUnknownDshAdapterId(evidence.adapterId)
  ) {
    return profile;
  }
  if (!hostEvidenceContextCompatible(evidence)) return profile;

  const events = new Set(evidence.events);
  const behavior: BehaviorBindings = { ...profile.behavior };
  let hookPolicy = profile.hookPolicy;

  if (events.has("agent/pre-step")) {
    behavior.sessionStart = plugin("agent/pre-step");
    behavior.workflowState = plugin("agent/pre-step");
  }
  if (events.has("shell/env")) {
    behavior.shellIdentity = config("DSH_PHRONIA_CONTEXT_ID");
  }
  if (events.has("tools/pre-execute")) {
    behavior.subagentContext = plugin("tools/pre-execute");
    // `ask` is an approval gate, not a verified hard deny; keep it in the
    // inject bucket so `task.dispatchAdmission` never overclaims `block`.
    hookPolicy =
      evidence.capabilities.dispatchAdmission === "block" ? "block" : "inject";
  }

  return { ...profile, behavior, hookPolicy };
}

export function validateCapabilities(): MatrixViolation[] {
  const violations: MatrixViolation[] = [];
  for (const id of PLATFORM_IDS) {
    const capabilities = CAPABILITIES[id];
    if (!capabilities) {
      violations.push({ platform: id, message: "missing capability entry" });
      continue;
    }
    for (const [name, mechanism] of Object.entries(capabilities.behavior)) {
      if (mechanism.kind === "none" && mechanism.reason.trim().length < 10) {
        violations.push({
          platform: id,
          message: `${name}: none requires a reason of at least 10 characters`,
        });
      }
    }
    const hookPolicies: readonly string[] = ["block", "inject", "unknown"];
    if (!hookPolicies.includes(capabilities.hookPolicy)) {
      violations.push({
        platform: id,
        message: `hookPolicy must be block, inject, or unknown; got ${String(
          capabilities.hookPolicy,
        )}`,
      });
    }
  }
  return violations;
}
