/**
 * Capability matrix renderers.
 *
 * `phronia platforms --matrix` (table), `--markdown` (docs page), and the
 * `--check` drift comparison all render from the same code so the checked-in
 * `docs/platform-matrix.md` cannot describe a different matrix.
 */

import {
  adaptersFor,
  capabilitiesFor,
  CAPABILITIES,
  PLATFORM_IDS,
  type AdapterCapabilityProfile,
  type Mechanism,
  type PlatformId,
} from "@phronia/core";
import { AI_TOOLS } from "../types/ai-tools.js";

export function formatMechanism(mechanism: Mechanism): string {
  if (mechanism.kind === "none") return "—";
  if ("event" in mechanism && mechanism.event) return `${mechanism.kind} ${mechanism.event}`;
  return mechanism.detail ? `${mechanism.kind} ${mechanism.detail}` : mechanism.kind;
}

/**
 * Subsequent generations reuse the first generation's mechanism kind, so the
 * `(v2)` half of a joined cell names only what changed (the event/detail),
 * matching the documented `... (v1) / ... (v2)` shape.
 */
function mechanismTail(mechanism: Mechanism): string {
  if (mechanism.kind === "none") return "—";
  if ("event" in mechanism && mechanism.event) return mechanism.event;
  return mechanism.detail ?? mechanism.kind;
}

interface AdapterProfile {
  version: string;
  capabilities: AdapterCapabilityProfile;
}

function adapterProfiles(id: PlatformId): AdapterProfile[] {
  const adapters = adaptersFor(id);
  if (adapters.length === 0) {
    return [{ version: "", capabilities: capabilitiesFor(id) }];
  }
  return adapters.map((adapter) => ({
    version: adapter.id.split("@")[1] ?? adapter.id,
    capabilities: capabilitiesFor(id, adapter.id),
  }));
}

/**
 * Render one mechanism column across a platform's adapter generations.
 *
 * A single generation renders once. Multiple generations whose rendered
 * mechanisms are identical also render once (e.g. `native .opencode/agents`);
 * differing mechanisms join as `mechanism (v1) / tail (v2)` so generation
 * overrides are visible in the docs instead of collapsing to the base profile.
 */
function renderMechanismColumn(
  profiles: readonly AdapterProfile[],
  select: (capabilities: AdapterCapabilityProfile) => Mechanism,
): string {
  const mechanisms = profiles.map((profile) => select(profile.capabilities));
  const rendered = mechanisms.map(formatMechanism);
  if (new Set(rendered).size === 1) {
    return rendered[0] ?? "—";
  }
  return profiles
    .map((profile, index) => {
      const mechanism = mechanisms[index];
      const text = index === 0 ? formatMechanism(mechanism) : mechanismTail(mechanism);
      return `${text} (${profile.version})`;
    })
    .join(" / ");
}

/**
 * Detail-column text keeps the `none` reason (the old detail table surfaced
 * it) while showing the full mechanism for every active binding.
 */
function mechanismDetail(mechanism: Mechanism): string {
  return mechanism.kind === "none" ? mechanism.reason : formatMechanism(mechanism);
}

function mechanismDetailTail(mechanism: Mechanism): string {
  if (mechanism.kind === "none") return mechanism.reason;
  if ("event" in mechanism && mechanism.event) return mechanism.event;
  return mechanism.detail ?? mechanism.kind;
}

function renderDetailColumn(
  profiles: readonly AdapterProfile[],
  select: (capabilities: AdapterCapabilityProfile) => Mechanism,
): string {
  const mechanisms = profiles.map((profile) => select(profile.capabilities));
  const rendered = mechanisms.map(mechanismDetail);
  if (new Set(rendered).size === 1) {
    return rendered[0] ?? "—";
  }
  return profiles
    .map((profile, index) => {
      const mechanism = mechanisms[index];
      const text =
        index === 0 ? mechanismDetail(mechanism) : mechanismDetailTail(mechanism);
      return `${text} (${profile.version})`;
    })
    .join(" / ");
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function matrixCells(id: PlatformId): string[] {
  const profiles = adapterProfiles(id);
  return [
    adaptersFor(id)
      .map((entry) => `${entry.id}${entry.harnessRange ? ` (${entry.harnessRange})` : ""}`)
      .join(", "),
    renderMechanismColumn(profiles, (c) => c.behavior.sessionStart),
    renderMechanismColumn(profiles, (c) => c.behavior.subagentContext),
    renderMechanismColumn(profiles, (c) => c.behavior.workflowState),
    renderMechanismColumn(profiles, (c) => c.behavior.shellIdentity),
    renderMechanismColumn(profiles, (c) => c.behavior.agentDefinitions),
    profiles[0]?.capabilities.loopControl ?? CAPABILITIES[id].loopControl,
  ];
}

/**
 * Pick the richest evidence across the base profile and every adapter
 * generation. Adapter overrides carry newer audits (e.g. OpenCode v2); the
 * base evidence wins on a timestamp tie so a Phase 0 baseline is not replaced
 * by a same-day plugin note.
 */
function evidenceFor(id: PlatformId): AdapterCapabilityProfile["evidence"] {
  let best = CAPABILITIES[id].evidence;
  for (const profile of adapterProfiles(id)) {
    if (profile.capabilities.evidence.verifiedAt > best.verifiedAt) {
      best = profile.capabilities.evidence;
    }
  }
  return best;
}

export function renderMatrixTable(): string {
  const header = [
    "Platform".padEnd(16),
    "SessionStart".padEnd(34),
    "Subagent".padEnd(34),
    "WorkflowState".padEnd(34),
    "Shell".padEnd(24),
    "Loop",
  ].join(" ");
  const lines = [header];
  for (const id of PLATFORM_IDS) {
    const [, sessionStart, subagent, workflowState, shellIdentity, loop] =
      matrixCells(id);
    lines.push(
      [
        id.padEnd(16),
        (sessionStart ?? "—").padEnd(34),
        (subagent ?? "—").padEnd(34),
        (workflowState ?? "—").padEnd(34),
        (shellIdentity ?? "—").padEnd(24),
        loop ?? "",
      ].join(" "),
    );
  }
  return lines.join("\n");
}

export function renderMatrixMarkdown(): string {
  const lines: string[] = [
    "# Platform capability matrix",
    "",
    "Generated by `phronia platforms --matrix --markdown`. Do not edit by hand.",
    "",
    "| Platform | Adapter | Session start | Sub-agent context | Workflow state | Shell identity | Agent definitions | Loop |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const id of PLATFORM_IDS) {
    lines.push(
      `| \`${id}\` | ${matrixCells(id)
        .map(cell)
        .join(" | ")} |`,
    );
  }

  lines.push(
    "",
    "## Environment capabilities",
    "",
    "These are platform-level capabilities, not the current project's state. A project",
    "that happens to lack a git remote does not change the platform declaration.",
    "",
    "| Platform | git repo | git remote | symlinks |",
    "|---|---|---|---|",
  );
  for (const id of PLATFORM_IDS) {
    const environment = CAPABILITIES[id].environment;
    lines.push(
      `| \`${id}\` | ${environment.gitRepo} | ${environment.gitRemote} | ${environment.symlinks} |`,
    );
  }

  lines.push(
    "",
    "## Mechanism details and evidence",
    "",
    "| Platform | Session start detail | Sub-agent detail | Evidence |",
    "|---|---|---|---|",
  );
  for (const id of PLATFORM_IDS) {
    const profiles = adapterProfiles(id);
    const evidence = evidenceFor(id);
    lines.push(
      `| \`${id}\` | ${[
        renderDetailColumn(profiles, (c) => c.behavior.sessionStart),
        renderDetailColumn(profiles, (c) => c.behavior.subagentContext),
        `${evidence.verifiedAt}, ${evidence.verifiedBy}${evidence.notes ? `: ${evidence.notes}` : ""}`,
      ]
        .map(cell)
        .join(" | ")} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export interface MatrixCheckResult {
  problems: string[];
}

/**
 * Structural checks that do not need the project's files. The caller adds
 * template-directory and docs drift checks where it knows the filesystem.
 */
export function checkMatrixStructure(): MatrixCheckResult {
  const problems: string[] = [];
  for (const id of PLATFORM_IDS) {
    if (!AI_TOOLS[id]) {
      problems.push(`${id}: missing AI_TOOLS entry`);
    }
    if (!CAPABILITIES[id]) {
      problems.push(`${id}: missing capability entry`);
    }
  }
  return { problems };
}
