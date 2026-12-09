/**
 * `phronia doctor` — explain which features are available and why not.
 *
 * Joins three sources: the platform capability matrix, the project's
 * environment, and the harness adapter actually selected for each configured
 * platform. An adapter that never wrote a handshake is reported as degraded —
 * that is how a plugin that loads but never runs becomes visible.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  featureStatus,
  CAPABILITIES,
  CONTEXT_SCHEMA_VERSION,
  compileRules,
  gateReportForDoctor,
  handshakeAgeMs,
  hostEvidenceAgeMs,
  HOST_EVIDENCE_STALE_MS,
  isHostEvidenceStale,
  PLATFORM_IDS,
  nodeFs,
  probeHarnessVersion,
  readAdapterManifest,
  readConfig,
  readHandshake,
  readHostEvidence,
  resolveCapabilities,
  selectZcodePath,
  zcodePluginGuidance,
  type ZcodePathState,
  selectAdapter,
  type AdapterSelection,
  type AdapterStatus,
  type FeatureId,
  type HookPolicy,
  type PlatformId,
  type ParallelConfig,
  type RuntimeHostEvidence,
} from "@phronia/core";
import { resolveWorktreeRoot } from "@phronia/core/task";
import { createGitPort } from "../adapters/git.js";
import { getConfiguredPlatforms } from "../configurators/index.js";
import { collectDshTemplates } from "../configurators/dsh.js";
import { ensureZcodePlugin } from "../configurators/zcode-plugin.js";
import { listWorktreesWithRoot } from "../services/workspace.js";
import { writeFileAtomic } from "../utils/atomic-write.js";
import { ensureWorktreeIgnored } from "../utils/ensure-gitignore.js";
import { computeHash, loadHashes, updateHashes } from "../utils/template-hash.js";
import {
  readSpecStates,
  summarizeSpecStates,
} from "../services/spec-status.js";
import { AI_TOOLS } from "../types/ai-tools.js";
import { refreshAdapterManifest } from "./adapter-manifest.js";

export interface DoctorEnvironment {
  gitRepo: boolean;
  gitRemote: boolean;
}

export interface DoctorFeature {
  id: FeatureId;
  available: boolean;
  reason?: string;
}

export interface DoctorAdapterReport {
  adapterId: string | null;
  harnessVersion: string | null;
  source: string;
  status: AdapterStatus;
  reason: string;
  fallback: string;
  lastHandshakeAt: string | null;
  lastHandshakeAgeMs: number | null;
}

export interface DoctorPluginReport {
  present: boolean;
  pluginId: string | null;
  version: string | null;
  apiVersion: string | null;
  contextSchemaVersion: number | null;
  adapterId: string | null;
  harnessVersion: string | null;
  events: string[];
  at: string | null;
  ageMs: number | null;
  stale: boolean;
  schemaDrift: boolean;
  /** `phronia_dispatch` tool availability (dsh plugin capability). */
  dispatch: boolean;
  /** `phronia_wait` tool availability (dsh plugin capability). */
  wait: boolean;
  reason?: string;
}

export interface DoctorPlatformReport {
  id: PlatformId;
  name: string;
  adapter: DoctorAdapterReport;
  /** Present when a runtime host-plugin evidence file exists (dsh Phase 1). */
  plugin: DoctorPluginReport;
  /** Present only for loopControl: full platforms. */
  gate?: {
    allowed: boolean;
    coverage: number;
    requiredCoverage: number;
    violations: { code: string; severity: string; message: string }[];
  };
  /** Present only for ZCode: which of the three integration paths is active. */
  zcode?: {
    path: ZcodePathState["selected"]["kind"];
    buildClass: string;
    trust: ZcodePathState["trust"];
    reason: string;
    pluginSupport: ZcodePathState["pluginSupport"];
    pluginInstalled: boolean;
    pluginTrustRequired: boolean;
  };
  features: DoctorFeature[];
  /** Dispatch admission: can this harness block a sub-agent dispatch? */
  dispatchAdmission: {
    hookPolicy: HookPolicy;
    enforce: ParallelConfig["dispatch"]["enforce"];
    canBlock: boolean;
    available: boolean;
    reason?: string;
  };
}

export interface DoctorReport {
  projectRoot: string;
  environment: DoctorEnvironment;
  platforms: DoctorPlatformReport[];
  /** Read-only task-side worktree input configuration (S3/R6-R7). */
  task: DoctorTaskConfigReport;
  /** Build-cache configuration hints (S3/R8). */
  parallel: DoctorParallelReport;
  /** Present when doctor checked/repaired the project-local ZCode plugin. */
  zcodePlugin?: {
    changed: boolean;
    pluginDir: string;
    warnings: string[];
  };
  /**
   * Present when doctor repaired project `@phronia/dsh` template drift.
   * Profile writes are never performed here.
   */
  dshAssets?: {
    changed: string[];
    kept: string[];
  };
}

export interface DoctorTaskInputReport {
  count: number;
  paths: string[];
  available: boolean;
  reason?: string;
}

export interface DoctorTaskConfigReport {
  worktreeInputs: DoctorTaskInputReport;
  ignoredInputs: DoctorTaskInputReport;
  /** Where task worktrees live and whether git ignores that location. */
  worktreeRoot: {
    absolute: string;
    relativeFromRepo: string | null;
    outsideRepo: boolean;
    source: "config" | "default" | "ephemeral";
    ignored: boolean;
    gitignoreFile: string | null;
    pattern: string | null;
    reason: string | null;
  };
  /** Registered worktrees that live outside the current root. */
  legacyWorktrees: {
    count: number;
    entries: { taskRef: string; path: string; exists: boolean }[];
  };
  /** Git worktrees with no registry entry; Phronia did not create them. */
  unmanagedWorktrees: {
    count: number;
    outsideRoot: number;
    entries: { path: string; branch: string; insideRoot: boolean }[];
  };
  /** Post-integration spec sync visibility (R10). */
  specSync: {
    pending: string[];
    failed: string[];
    synced: number;
    available: boolean;
    reason?: string;
  };
}

export interface DoctorParallelReport {
  build: {
    cargoTargetDir: ParallelConfig["build"]["cargoTargetDir"];
    sccache: boolean;
    hints: string[];
  };
}

const FEATURES: readonly FeatureId[] = [
  "context.sessionStart",
  "context.subagent",
  "context.workflowState",
  "context.shellIdentity",
  "task.branch",
  "task.worktree",
  "task.dispatchAdmission",
  "crossRepo.task",
  "rules.gate",
  "coordinator.mode",
];

export interface DoctorOptions {
  cwd: string;
  platform?: string;
  json?: boolean;
  /** Disable `harness --version` probes (tests, offline machines). */
  probe?: boolean;
  /** Rewrite `.phronia/manifest.json` from this run. */
  refreshManifest?: boolean;
  /** Exit non-zero on unsupported or schema-drift adapters. */
  check?: boolean;
  /**
   * Install/repair the project-local ZCode plugin before reporting. Defaults
   * to true; `--no-fix` makes doctor read-only.
   */
  fix?: boolean;
}

export function collectDoctorReport(options: DoctorOptions): DoctorReport {
  const projectRoot = path.resolve(options.cwd);
  const environment = detectEnvironment(projectRoot);
  let ids: PlatformId[];
  if (options.platform) {
    ids = (PLATFORM_IDS as readonly string[]).includes(options.platform)
      ? [options.platform as PlatformId]
      : [];
  } else {
    const configured = [...getConfiguredPlatforms(projectRoot)].sort();
    ids = configured.length > 0 ? (configured as PlatformId[]) : [];
  }

  const config = readConfig(projectRoot, nodeFs).value;
  return {
    projectRoot,
    environment,
    task: taskConfigReport(projectRoot, environment, config.parallel),
    parallel: parallelBuildReport(projectRoot, config.parallel),
    platforms: ids.map((id) => {
      const selection = detectAdapter(
        projectRoot,
        id,
        options.probe !== false,
      );
      const handshake = readHandshake(projectRoot, id);
      const age = handshakeAgeMs(handshake);
      const evidence = readHostEvidence(projectRoot, id);
      const plugin = pluginReport(evidence, selection.adapter?.id ?? null);
      const resolved = resolveCapabilities(
        id,
        selection.adapter?.id ?? null,
        evidence,
      );
      return {
        id,
        name: AI_TOOLS[id].name,
        adapter: adapterReport(
          selection,
          handshake,
          age,
          plugin.schemaDrift ? plugin.reason ?? null : null,
        ),
        plugin,
        ...(CAPABILITIES[id].loopControl === "full"
          ? { gate: gateReport(projectRoot) }
          : {}),
        ...(id === "zcode"
          ? { zcode: zcodeReport(projectRoot, selection, handshake) }
          : {}),
        features: FEATURES.map((feature) =>
          doctorFeature(
            id,
            feature,
            environment,
            evidence,
            selection.adapter?.id ?? null,
          ),
        ),
        dispatchAdmission: dispatchAdmissionReport(
          resolved.hookPolicy,
          config.parallel,
        ),
      };
    }),
  };
}

function taskConfigReport(
  projectRoot: string,
  environment: DoctorEnvironment,
  parallel: ParallelConfig,
): DoctorTaskConfigReport {
  const usable = environment.gitRepo;
  const unavailability = usable
    ? undefined
    : "not a git repository; worktrees cannot be created";

  return {
    worktreeRoot: worktreeRootReport(projectRoot, parallel, usable),
    ...worktreeInventoryReport(projectRoot, parallel, usable),
    worktreeInputs: {
      count: parallel.inputs.length,
      paths: parallel.inputs.map((input) => `${input.path} (${input.mode})`),
      available: usable,
      ...(unavailability !== undefined
        ? { reason: unavailability }
        : parallel.inputs.length === 0
          ? {
              reason:
                "no parallel.inputs configured; worktrees get no extra build inputs",
            }
          : {}),
    },
    ignoredInputs: {
      count: parallel.integration.ignoredInputs.length,
      paths: [...parallel.integration.ignoredInputs],
      available: usable,
      ...(unavailability !== undefined
        ? { reason: unavailability }
        : parallel.integration.ignoredInputs.length === 0
          ? {
              reason:
                "no ignored inputs; every uncommitted path still blocks integrate",
            }
          : {}),
    },
    specSync: specSyncReport(projectRoot),
  };
}

/**
 * Where task worktrees live, whether git ignores that location, and which
 * registered worktrees sit outside it (created under the old layout or
 * attached from a sibling directory). Read-only: `dryRun` keeps doctor from
 * repairing anything.
 */
function worktreeRootReport(
  projectRoot: string,
  parallel: ParallelConfig,
  usable: boolean,
): DoctorTaskConfigReport["worktreeRoot"] {
  const root = resolveWorktreeRoot({
    configuredDir: parallel.worktreeDir,
    configuredDirSource: parallel.worktreeDirSource,
    mainRoot: projectRoot,
    location: parallel.location,
  });
  if (!usable) {
    return {
      absolute: root.absolute,
      relativeFromRepo: root.relativeFromRepo,
      outsideRepo: root.outsideRepo,
      source: root.source,
      ignored: false,
      gitignoreFile: null,
      pattern: null,
      reason: "not a git repository",
    };
  }
  const outcome = ensureWorktreeIgnored({
    mainRoot: projectRoot,
    root,
    git: createGitPort(),
    dryRun: true,
  });
  return {
    absolute: root.absolute,
    relativeFromRepo: root.relativeFromRepo,
    outsideRepo: root.outsideRepo,
    source: root.source,
    ignored: outcome.ignored,
    gitignoreFile: outcome.path,
    pattern: outcome.pattern,
    reason: outcome.reason,
  };
}

function worktreeInventoryReport(
  projectRoot: string,
  parallel: ParallelConfig,
  usable: boolean,
): Pick<DoctorTaskConfigReport, "legacyWorktrees" | "unmanagedWorktrees"> {
  if (!usable) {
    return {
      legacyWorktrees: { count: 0, entries: [] },
      unmanagedWorktrees: { count: 0, outsideRoot: 0, entries: [] },
    };
  }
  const root = resolveWorktreeRoot({
    configuredDir: parallel.worktreeDir,
    configuredDirSource: parallel.worktreeDirSource,
    mainRoot: projectRoot,
    location: parallel.location,
  });
  let listing: ReturnType<typeof listWorktreesWithRoot>;
  try {
    listing = listWorktreesWithRoot({
      cwd: projectRoot,
      includeUnmanaged: true,
      includeMissing: true,
    });
  } catch {
    return {
      legacyWorktrees: { count: 0, entries: [] },
      unmanagedWorktrees: { count: 0, outsideRoot: 0, entries: [] },
    };
  }
  const legacy = listing.worktrees
    .filter((entry) => entry.managed === true || entry.provisional === true)
    .filter((entry) => !isInsideDirectory(root.absolute, entry.path))
    .map((entry) => ({
      taskRef: entry.taskRef,
      path: entry.path,
      exists: fs.existsSync(entry.path),
    }));
  const unmanaged = listing.unmanaged.map((entry) => ({
    path: entry.path,
    branch: entry.branch,
    insideRoot:
      entry.insideRoot ?? isInsideDirectory(root.absolute, entry.path),
  }));
  return {
    legacyWorktrees: { count: legacy.length, entries: legacy },
    unmanagedWorktrees: {
      count: unmanaged.length,
      outsideRoot: unmanaged.filter((entry) => !entry.insideRoot).length,
      entries: unmanaged,
    },
  };
}

function isInsideDirectory(parent: string, child: string): boolean {
  const normalizedParent = path.resolve(parent);
  const normalizedChild = path.resolve(child);
  return (
    normalizedChild === normalizedParent ||
    normalizedChild.startsWith(`${normalizedParent}${path.sep}`)
  );
}

function specSyncReport(
  projectRoot: string,
): DoctorTaskConfigReport["specSync"] {
  const tasksDir = path.join(projectRoot, ".phronia", "tasks");
  if (!fs.existsSync(tasksDir)) {
    return {
      pending: [],
      failed: [],
      synced: 0,
      available: false,
      reason: "no .phronia/tasks directory; nothing to sync",
    };
  }
  const summary = summarizeSpecStates(readSpecStates(projectRoot));
  return {
    pending: [...summary.pending],
    failed: [...summary.failed],
    synced: summary.synced,
    available: true,
  };
}

function parallelBuildReport(
  projectRoot: string,
  parallel: ParallelConfig,
): DoctorParallelReport {
  const hints: string[] = [];
  if (parallel.build.cargoTargetDir === "shared") {
    hints.push(
      `export CARGO_TARGET_DIR=${path.join(projectRoot, ".phronia", "cache", "cargo-target")}  # Cargo's target lock serializes concurrent builds`,
    );
  }
  if (parallel.build.sccache) {
    hints.push(
      "cargo install sccache && export RUSTC_WRAPPER=sccache  # optional shared compilation cache",
    );
  }
  return {
    build: {
      cargoTargetDir: parallel.build.cargoTargetDir,
      sccache: parallel.build.sccache,
      hints,
    },
  };
}

function dispatchAdmissionReport(
  hookPolicy: HookPolicy,
  parallel: ParallelConfig,
): DoctorPlatformReport["dispatchAdmission"] {
  const canBlock = hookPolicy === "block";
  if (canBlock) {
    return {
      hookPolicy,
      enforce: parallel.dispatch.enforce,
      canBlock,
      available: true,
    };
  }
  return {
    hookPolicy,
    enforce: parallel.dispatch.enforce,
    canBlock,
    available: false,
    reason:
      hookPolicy === "inject"
        ? "harness can inject context but cannot block a dispatch (guard only)"
        : "hook enforcement is unverified; treated as inject (fail closed)",
  };
}

export function runDoctorCommand(options: DoctorOptions): number {
  if (options.platform && !(PLATFORM_IDS as readonly string[]).includes(options.platform)) {
    process.stderr.write(`Unknown platform: ${options.platform}\n`);
    return 2;
  }

  const projectRoot = path.resolve(options.cwd);
  const configured =
    options.fix !== false ? getConfiguredPlatforms(projectRoot) : new Set();
  const hasZcodeHooks = fs.existsSync(
    path.join(projectRoot, ".zcode", "hooks", "phronia-hook.py"),
  );
  const shouldFix =
    options.fix !== false &&
    fs.existsSync(path.join(projectRoot, ".phronia")) &&
    (options.platform === "zcode" ||
      (!options.platform && (configured.has("zcode") || hasZcodeHooks)));

  let zcodePlugin: DoctorReport["zcodePlugin"];
  if (shouldFix) {
    try {
      zcodePlugin = ensureZcodePlugin(projectRoot);
    } catch (error) {
      process.stderr.write(
        `ZCode plugin: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }

  const report = collectDoctorReport(options);
  if (zcodePlugin) {
    report.zcodePlugin = zcodePlugin;
  }
  if (
    options.fix !== false &&
    options.platform === "dsh" &&
    fs.existsSync(path.join(projectRoot, ".phronia"))
  ) {
    try {
      report.dshAssets = repairDshProjectTemplates(projectRoot);
    } catch (error) {
      process.stderr.write(
        `dsh project assets: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  if (options.refreshManifest) {
    refreshManifest(report);
  }
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }
  const lines = [
    "Phronia doctor",
    `Project: ${report.projectRoot}`,
    `Environment: gitRepo=${report.environment.gitRepo ? "yes" : "no"} gitRemote=${report.environment.gitRemote ? "yes" : "no"}`,
  ];
  const taskConfig = report.task;
  const parallel = report.parallel;
  const worktreeRoot = taskConfig.worktreeRoot;
  lines.push(
    `Worktree root: ${worktreeRoot.relativeFromRepo ?? worktreeRoot.absolute} (${worktreeRoot.source}${worktreeRoot.outsideRepo ? ", outside repo" : ""})`,
    `  gitignored: ${worktreeRoot.ignored ? "yes" : "no"}${
      worktreeRoot.ignored
        ? ""
        : ` — ${worktreeRoot.reason ?? "pattern missing"}`
    }`,
  );
  if (taskConfig.legacyWorktrees.count > 0) {
    lines.push(
      `  legacy worktrees outside the root: ${taskConfig.legacyWorktrees.count}`,
    );
    for (const entry of taskConfig.legacyWorktrees.entries.slice(0, 5)) {
      lines.push(
        `    ${entry.taskRef || "(provisional)"} → ${entry.path}${entry.exists ? "" : " (missing)"}`,
      );
    }
    if (taskConfig.legacyWorktrees.entries.length > 5) {
      lines.push(`    … and ${taskConfig.legacyWorktrees.entries.length - 5} more`);
    }
    lines.push(
      "    these keep working where they are; new worktrees use the root above.",
      "    to reclaim one: finish its task, or `phronia task worktree remove <ref>`",
    );
  }
  if (taskConfig.unmanagedWorktrees.count > 0) {
    lines.push(
      `  unmanaged git worktrees: ${taskConfig.unmanagedWorktrees.count} (${taskConfig.unmanagedWorktrees.outsideRoot} outside the root)`,
    );
    for (const entry of taskConfig.unmanagedWorktrees.entries.slice(0, 5)) {
      lines.push(
        `    ${entry.branch || "(detached)"} → ${entry.path}${
          entry.insideRoot ? "" : " (outside root)"
        }`,
      );
    }
    if (taskConfig.unmanagedWorktrees.entries.length > 5) {
      lines.push(
        `    … and ${taskConfig.unmanagedWorktrees.entries.length - 5} more`,
      );
    }
    lines.push(
      "    Phronia did not create these and will not modify them; attach one with `phronia task worktree attach <ref> --path <dir>`",
    );
  }
  lines.push(
    `Worktree inputs: ${taskConfig.worktreeInputs.count} (${taskConfig.worktreeInputs.available ? "available" : `unavailable: ${taskConfig.worktreeInputs.reason ?? "unknown"}`})`,
    `Ignored inputs: ${taskConfig.ignoredInputs.count} (${taskConfig.ignoredInputs.available ? "available" : `unavailable: ${taskConfig.ignoredInputs.reason ?? "unknown"}`})`,
    `Build: cargo_target_dir=${parallel.build.cargoTargetDir} sccache=${parallel.build.sccache ? "yes" : "no"}`,
  );
  if (
    taskConfig.worktreeInputs.available &&
    taskConfig.worktreeInputs.reason !== undefined
  ) {
    lines.push(`  ${taskConfig.worktreeInputs.reason}`);
  }
  if (
    taskConfig.ignoredInputs.available &&
    taskConfig.ignoredInputs.reason !== undefined
  ) {
    lines.push(`  ${taskConfig.ignoredInputs.reason}`);
  }
  for (const hint of parallel.build.hints) {
    lines.push(`  hint: ${hint}`);
  }
  const specSync = taskConfig.specSync;
  if (!specSync.available) {
    lines.push(`Spec sync: unavailable${specSync.reason === undefined ? "" : `: ${specSync.reason}`}`);
  } else {
    if (specSync.pending.length > 0) {
      lines.push(`spec sync pending: ${specSync.pending.join(", ")}`);
    }
    if (specSync.failed.length > 0) {
      lines.push(`spec sync failed: ${specSync.failed.join(", ")}`);
    }
    if (specSync.pending.length === 0 && specSync.failed.length === 0) {
      lines.push(`spec sync ok (${specSync.synced} synced)`);
    }
  }
  if (report.zcodePlugin) {
    lines.push(
      `ZCode plugin: ${report.zcodePlugin.changed ? "installed/updated" : "ok"} (${report.zcodePlugin.pluginDir})`,
    );
    for (const warning of report.zcodePlugin.warnings) {
      lines.push(`  warning: ${warning}`);
    }
  }
  if (report.dshAssets) {
    lines.push(
      `dsh project assets: ${report.dshAssets.changed.length} repaired, ${report.dshAssets.kept.length} kept (user-modified)`,
    );
    for (const file of report.dshAssets.changed) {
      lines.push(`  repaired ${file}`);
    }
    for (const file of report.dshAssets.kept) {
      lines.push(`  kept modified ${file}`);
    }
  }
  if (report.platforms.length === 0) {
    lines.push("", "No Phronia platform is configured in this project.");
  }
  for (const platform of report.platforms) {
    const adapter = platform.adapter;
    lines.push(
      "",
      `${platform.name} (${platform.id})`,
      `  adapter ${adapter.adapterId ?? "(none)"}  harness ${adapter.harnessVersion ?? "unknown"} (${adapter.source})  ${adapter.status}${adapter.reason ? `: ${adapter.reason}` : ""}`,
      `  last handshake ${formatAge(adapter.lastHandshakeAgeMs)}`,
    );
    const plugin = platform.plugin;
    if (platform.id === "dsh" || plugin.present) {
      if (plugin.present) {
        lines.push(
          `  plugin ${plugin.pluginId ?? "@phronia/dsh"} ${plugin.version ?? "unknown"} (api ${plugin.apiVersion ?? "unknown"}, context schema ${plugin.contextSchemaVersion ?? "unknown"})`,
          `  plugin evidence ${formatAge(plugin.ageMs)}${plugin.stale ? " (stale)" : ""}${plugin.events.length > 0 ? ` — ${plugin.events.join(", ")}` : ""}`,
        );
        if (plugin.schemaDrift) {
          lines.push(`  plugin schema drift: ${plugin.reason ?? "adapter/context mismatch"}`);
        }
        if (platform.id === "dsh") {
          lines.push(
            `  plugin tools phronia_dispatch=${plugin.dispatch ? "yes" : "no"} phronia_wait=${plugin.wait ? "yes" : "no"}`,
          );
          if (!plugin.dispatch) {
            lines.push(
              "  dispatch fallback: native subagent tool with tools/pre-execute admission and child first-step context",
            );
          }
          if (!plugin.wait) {
            lines.push("  wait fallback: foreground dispatch (no phronia_wait)");
          }
        }
      } else {
        lines.push(
          `  plugin none — run \`phronia dsh install --all\` (or \`--profile <name>\`) to enable session and workflow context`,
        );
      }
    }
    if (platform.gate) {
      lines.push(
        `  gate ${platform.gate.allowed ? "pass" : "blocked"}: coverage ${(platform.gate.coverage * 100).toFixed(1)}% (required ${(platform.gate.requiredCoverage * 100).toFixed(1)}%)`,
      );
      for (const violation of platform.gate.violations) {
        lines.push(`    ${violation.severity} ${violation.code}: ${violation.message}`);
      }
    }
    if (platform.zcode) {
      lines.push(
        `  zcode path ${platform.zcode.path} (${platform.zcode.buildClass}, trust ${platform.zcode.trust}): ${platform.zcode.reason}`,
      );
      for (const guidance of zcodePluginGuidance(platform.zcode)) {
        lines.push(`  ${guidance}`);
      }
    }
    const admission = platform.dispatchAdmission;
    lines.push(
      `  dispatch admission hookPolicy=${admission.hookPolicy} enforce=${admission.enforce} canBlock=${admission.canBlock ? "yes" : "no"}${
        admission.reason === undefined ? "" : ` (${admission.reason})`
      }`,
    );
    for (const feature of platform.features) {
      lines.push(
        `  ${feature.id.padEnd(24)} ${feature.available ? "ok" : `unavailable: ${feature.reason ?? "unknown"}`}`,
      );
    }
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  if (options.check) {
    const bad = report.platforms.filter(
      (platform) =>
        platform.adapter.status === "unsupported" ||
        platform.adapter.status === "schema-drift",
    );
    return bad.length > 0 ? 1 : 0;
  }
  return 0;
}

function doctorFeature(
  platform: PlatformId,
  feature: FeatureId,
  environment: DoctorEnvironment,
  evidence: RuntimeHostEvidence | null,
  adapterId: string | null,
): DoctorFeature {
  const status = featureStatus(platform, feature, { adapterId, evidence });
  if (!status.available) {
    return { id: feature, available: false, reason: status.reason };
  }
  if (feature === "task.branch" && !environment.gitRepo) {
    return { id: feature, available: false, reason: "not a git repository" };
  }
  if (feature === "task.worktree" && !environment.gitRepo) {
    return { id: feature, available: false, reason: "not a git repository" };
  }
  if (feature === "crossRepo.task" && !environment.gitRemote) {
    return { id: feature, available: false, reason: "no git remote configured" };
  }
  return { id: feature, available: true };
}

function detectEnvironment(cwd: string): DoctorEnvironment {
  const gitRepo = git(cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
  if (!gitRepo) {
    return { gitRepo: false, gitRemote: false };
  }
  const remotes = git(cwd, ["remote"]);
  return { gitRepo: true, gitRemote: remotes.length > 0 };
}

function git(cwd: string, args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function detectAdapter(
  projectRoot: string,
  platform: PlatformId,
  probe: boolean,
): AdapterSelection {
  const detection = probe
    ? probeHarnessVersion(platform)
    : {
        status: "unknown" as const,
        harnessVersion: null,
        source: "none" as const,
        confidence: "low" as const,
        reason: "probing disabled",
      };
  const manifest = readAdapterManifest(projectRoot);
  const pin = readConfig(projectRoot, nodeFs).value.adapterPins[platform] ?? null;
  const recorded = manifest.platforms[platform]?.adapterId ?? null;
  return selectAdapter({ platform, detection, pin, recorded });
}

function adapterReport(
  selection: AdapterSelection,
  handshake: ReturnType<typeof readHandshake>,
  age: number | null,
  pluginDrift: string | null = null,
): DoctorAdapterReport {
  const adapter = selection.adapter;
  let status = selection.status;
  let reason = selection.reason;
  if (status === "ok" && adapter) {
    if (handshake?.adapterId && handshake.adapterId !== adapter.id) {
      status = "schema-drift";
      reason = `handshake reports ${handshake.adapterId}, expected ${adapter.id}`;
    } else if (pluginDrift) {
      status = "schema-drift";
      reason = pluginDrift;
    } else if (!handshake && adapter.id === "opencode@v2") {
      // v2 loads local plugins through the server; a missing handshake means
      // the plugin has not run yet (or is disabled), not that the adapter is bad.
      reason = "opencode@v2 selected; no handshake yet — the plugin may not have loaded";
    }
  }
  return {
    adapterId: adapter?.id ?? null,
    harnessVersion: selection.detection.harnessVersion,
    source: selection.detection.source,
    status,
    reason,
    fallback: selection.fallback,
    lastHandshakeAt: handshake?.at ?? null,
    lastHandshakeAgeMs: age,
  };
}

/**
 * Summarize the runtime plugin evidence. Structural problems make the reader
 * return `null` (reported as absent); a readable record with a different
 * adapter or context schema is reported as schema drift.
 */
/**
 * Repair project-local `@phronia/dsh` template drift.
 *
 * Only files whose on-disk bytes still match the tracked template hash are
 * rewritten; a user-modified file is kept and reported. Nothing here touches a
 * dsh profile, so `doctor --fix` stays inside the project.
 */
export function repairDshProjectTemplates(projectRoot: string): {
  changed: string[];
  kept: string[];
} {
  const desired = collectDshTemplates();
  const hashes = loadHashes(projectRoot);
  const changed: string[] = [];
  const kept: string[] = [];
  const written = new Map<string, string>();
  for (const [relative, content] of desired) {
    const absolute = path.join(projectRoot, relative);
    if (!fs.existsSync(absolute)) {
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileAtomic(absolute, content);
      changed.push(relative);
      written.set(relative, content);
      continue;
    }
    const current = fs.readFileSync(absolute, "utf8");
    if (current === content) continue;
    const tracked = hashes[relative];
    if (tracked && tracked === computeHash(current)) {
      writeFileAtomic(absolute, content);
      changed.push(relative);
      written.set(relative, content);
    } else {
      kept.push(relative);
    }
  }
  if (written.size > 0) updateHashes(projectRoot, written);
  return { changed, kept };
}

function pluginReport(
  evidence: RuntimeHostEvidence | null,
  selectedAdapterId: string | null,
): DoctorPluginReport {
  const ageMs = hostEvidenceAgeMs(evidence);
  if (!evidence) {
    return {
      present: false,
      pluginId: null,
      version: null,
      apiVersion: null,
      contextSchemaVersion: null,
      adapterId: null,
      harnessVersion: null,
      events: [],
      at: null,
      ageMs: null,
      stale: false,
      schemaDrift: false,
      dispatch: false,
      wait: false,
    };
  }
  const drift = pluginDriftReason(evidence, selectedAdapterId);
  return {
    present: true,
    pluginId: evidence.plugin.id,
    version: evidence.plugin.version,
    apiVersion: evidence.plugin.apiVersion,
    contextSchemaVersion: evidence.plugin.contextSchemaVersion,
    adapterId: evidence.adapterId,
    harnessVersion: evidence.harnessVersion,
    events: [...evidence.events],
    at: evidence.at,
    ageMs,
    stale: isHostEvidenceStale(ageMs, HOST_EVIDENCE_STALE_MS),
    schemaDrift: drift !== null,
    dispatch: evidence.capabilities.dispatch === true,
    wait: evidence.capabilities.wait === true,
    ...(drift === null ? {} : { reason: drift }),
  };
}

function pluginDriftReason(
  evidence: RuntimeHostEvidence | null,
  selectedAdapterId: string | null,
): string | null {
  if (!evidence) return null;
  if (evidence.plugin.contextSchemaVersion !== CONTEXT_SCHEMA_VERSION) {
    return `plugin evidence context schema ${evidence.plugin.contextSchemaVersion}, expected ${CONTEXT_SCHEMA_VERSION}`;
  }
  if (selectedAdapterId && evidence.adapterId !== selectedAdapterId) {
    return `plugin evidence reports ${evidence.adapterId}, expected ${selectedAdapterId}`;
  }
  return null;
}

function refreshManifest(report: DoctorReport): void {
  refreshAdapterManifest(report.projectRoot, {
    platforms: report.platforms.map((platform) => platform.id),
    probe: false,
  });
}

function formatAge(ageMs: number | null): string {
  if (ageMs === null) return "never";
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 120) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function zcodeReport(
  projectRoot: string,
  selection: AdapterSelection,
  handshake: ReturnType<typeof readHandshake>,
): NonNullable<DoctorPlatformReport["zcode"]> {
  let pin: "plugin" | "project-hooks" | "bridge" | "prelude" | null = null;
  try {
    const envPin = process.env.PHRONIA_ZCODE_PATH;
    const validEnvPin =
      envPin === "plugin" ||
      envPin === "project-hooks" ||
      envPin === "bridge" ||
      envPin === "prelude"
        ? envPin
        : null;
    pin = readConfig(projectRoot, nodeFs).value.zcodePath ?? validEnvPin;
  } catch {
    pin = null;
  }
  const bridgePath = process.env.PHRONIA_ZCODE_BRIDGE ?? "";
  const pluginDir = ".zcode/plugins/phronia";
  const pluginInstalled = fs.existsSync(
    path.join(projectRoot, ...pluginDir.split("/"), ".zcode-plugin", "plugin.json"),
  );
  const state = selectZcodePath({
    version: selection.detection.harnessVersion,
    versionSource:
      selection.detection.source === "cli" ? "cli-probe" : "none",
    pin,
    handshake,
    bridgeInstalled: Boolean(bridgePath),
    bridgePath,
    pluginInstalled,
    pluginDir,
  });
  return {
    path: state.selected.kind,
    buildClass: state.build.class,
    trust: state.trust,
    reason: state.reason,
    pluginSupport: state.pluginSupport,
    pluginInstalled: state.pluginInstalled,
    pluginTrustRequired: state.pluginTrustRequired,
  };
}

export function runZcodeDetectCommand(options: {
  cwd: string;
  json?: boolean;
}): number {
  const report = collectDoctorReport({ cwd: options.cwd, platform: "zcode" });
  const platform = report.platforms[0];
  if (!platform) {
    process.stderr.write("ZCode adapter is not registered\n");
    return 2;
  }
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ adapter: platform.adapter, zcode: platform.zcode }, null, 2)}\n`,
    );
    return 0;
  }
  const zcode = platform.zcode;
  if (!zcode) {
    process.stderr.write("ZCode path state is unavailable\n");
    return 2;
  }
  process.stdout.write(
    [
      `ZCode adapter: ${platform.adapter.adapterId ?? "(none)"}`,
      `Harness: ${platform.adapter.harnessVersion ?? "unknown"} (${platform.adapter.source})`,
      `Path: ${zcode.path}`,
      `Build class: ${zcode.buildClass}`,
      `Trust: ${zcode.trust}`,
      `Reason: ${zcode.reason}`,
      ...zcodePluginGuidance(zcode),
    ].join("\n") + "\n",
  );
  return 0;
}

function gateReport(projectRoot: string): NonNullable<DoctorPlatformReport["gate"]> {
  const rules = compileRules(projectRoot).rules;
  const changedPaths = gitChangedPaths(projectRoot);
  const report = gateReportForDoctor(projectRoot, rules, changedPaths);
  if (!report) {
    return { allowed: true, coverage: 1, requiredCoverage: 1, violations: [] };
  }
  return {
    allowed: report.result.allowed,
    coverage: report.result.coverage,
    requiredCoverage: report.result.requiredCoverage,
    violations: report.result.violations.map((violation) => ({
      code: violation.code,
      severity: violation.severity,
      message: violation.message,
    })),
  };
}

function gitChangedPaths(root: string): string[] {
  const output = git(root, ["status", "--porcelain"]);
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}
