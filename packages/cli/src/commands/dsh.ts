/**
 * `phronia dsh` — explicit DeepSeek Harness profile lifecycle.
 *
 * Installing into a dsh profile is a host write, not a project write, so it is
 * never implicit. `phronia init --dsh` only prints the command;
 * `--with-dsh-plugin` opts into running it. `phronia dsh install` is
 * idempotent: an already-present plugin is updated, not duplicated.
 */

import { spawnSync } from "node:child_process";
import {
  CONTEXT_SCHEMA_VERSION,
  featureStatus,
  findProjectRoot,
  hostEvidenceAgeMs,
  HOST_EVIDENCE_STALE_MS,
  isHostEvidenceStale,
  readHostEvidence,
  type FeatureId,
  type RuntimeHostEvidence,
} from "@phronia/core";
import { resolveAdapter } from "../platform/selection.js";
import { compareVersions } from "../utils/compare-versions.js";

export const DSH_PLUGIN_PACKAGE = "@phronia/dsh";
export const DSH_DEFAULT_PROFILE = "web";

const STATUS_FEATURES: readonly FeatureId[] = [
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

export interface DshRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface DshRunnerOptions {
  cwd: string;
  timeoutMs?: number;
}

export type DshRunner = (
  command: string,
  args: readonly string[],
  options: DshRunnerOptions,
) => DshRunResult;

export const defaultDshRunner: DshRunner = (command, args, options) => {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error ? { error: result.error.message } : {}),
  };
};

export interface DshInstallOptions {
  cwd: string;
  profiles: readonly string[];
  dryRun?: boolean;
  force?: boolean;
  runner?: DshRunner;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

export interface DshInstallAction {
  profile: string;
  action: "add" | "update";
  ok: boolean;
  error?: string;
}

export interface DshInstallResult {
  ok: boolean;
  actions: DshInstallAction[];
}

export function installDshPlugin(options: DshInstallOptions): DshInstallResult {
  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err = options.err ?? ((line: string) => process.stderr.write(`${line}\n`));
  const runner = options.runner ?? defaultDshRunner;
  const profiles = normalizeProfiles(options.profiles, err);
  if (!profiles) {
    return { ok: false, actions: [] };
  }

  if (options.dryRun) {
    for (const profile of profiles) {
      out(`would run: dsh plugin --profile ${profile} add ${DSH_PLUGIN_PACKAGE}`);
    }
    out("Dry run: no profile was modified.");
    return {
      ok: true,
      actions: profiles.map((profile) => ({
        profile,
        action: "add",
        ok: true,
      })),
    };
  }

  const binary = resolveDshBinary();
  const probe = runner(binary, ["--version"], { cwd: options.cwd, timeoutMs: 5_000 });
  if (probe.error) {
    err(
      `Error: dsh is not available (${probe.error}). Install dsh or set DSH_BIN.`,
    );
    return { ok: false, actions: [] };
  }

  const actions: DshInstallAction[] = [];
  for (const profile of profiles) {
    const before = queryInstalled(binary, profile, options.cwd, runner);
    const action: "add" | "update" =
      before.installed && !options.force ? "update" : "add";
    const args = ["plugin", "--profile", profile, action, DSH_PLUGIN_PACKAGE];
    out(`$ ${binary} ${args.join(" ")}`);
    const result = runner(binary, args, { cwd: options.cwd });
    if (result.status !== 0 || result.error) {
      const detail =
        result.error ??
        firstNonEmptyLine(result.stderr) ??
        `exit code ${String(result.status)}`;
      actions.push({ profile, action, ok: false, error: detail });
      err(`Error: profile ${profile}: ${detail}`);
      continue;
    }

    // Verify only when the host's list command proved usable before the
    // install. Older dsh builds without `plugin list` still install fine.
    if (before.supported) {
      const after = queryInstalled(binary, profile, options.cwd, runner);
      if (after.supported && !after.installed) {
        actions.push({
          profile,
          action,
          ok: false,
          error: "plugin not listed after install",
        });
        err(
          `Error: profile ${profile}: ${DSH_PLUGIN_PACKAGE} was not listed after install.`,
        );
        continue;
      }
    }
    actions.push({ profile, action, ok: true });
    out(`✓ ${DSH_PLUGIN_PACKAGE} ${action === "add" ? "added to" : "updated in"} profile ${profile}`);
  }

  const ok = actions.every((action) => action.ok);
  if (ok) {
    out("");
    out("Restart dsh for the profile changes to load.");
    out(`Then run: phronia dsh status`);
  }
  return { ok, actions };
}

export interface DshLifecycleOptions {
  cwd: string;
  profiles: readonly string[];
  dryRun?: boolean;
  runner?: DshRunner;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

export interface DshLifecycleAction {
  profile: string;
  action: "update" | "remove";
  ok: boolean;
  error?: string;
}

export interface DshLifecycleResult {
  ok: boolean;
  actions: DshLifecycleAction[];
}

/**
 * Shared update/uninstall path.
 *
 * `install` is deliberately separate: it chooses add vs update from the
 * host list. These two commands are explicit lifecycle operations, and they
 * verify the host list afterwards the same way install does.
 */
function runDshLifecycle(
  action: "update" | "remove",
  options: DshLifecycleOptions,
): DshLifecycleResult {
  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err = options.err ?? ((line: string) => process.stderr.write(`${line}\n`));
  const runner = options.runner ?? defaultDshRunner;
  const profiles = normalizeProfiles(options.profiles, err);
  if (!profiles) {
    return { ok: false, actions: [] };
  }

  if (options.dryRun) {
    for (const profile of profiles) {
      out(
        `would run: dsh plugin --profile ${profile} ${action} ${DSH_PLUGIN_PACKAGE}`,
      );
    }
    out("Dry run: no profile was modified.");
    return {
      ok: true,
      actions: profiles.map((profile) => ({ profile, action, ok: true })),
    };
  }

  const binary = resolveDshBinary();
  const probe = runner(binary, ["--version"], { cwd: options.cwd, timeoutMs: 5_000 });
  if (probe.error) {
    err(
      `Error: dsh is not available (${probe.error}). Install dsh or set DSH_BIN.`,
    );
    return { ok: false, actions: [] };
  }

  const actions: DshLifecycleAction[] = [];
  for (const profile of profiles) {
    const before = queryInstalled(binary, profile, options.cwd, runner);
    const args = ["plugin", "--profile", profile, action, DSH_PLUGIN_PACKAGE];
    out(`$ ${binary} ${args.join(" ")}`);
    const result = runner(binary, args, { cwd: options.cwd });
    if (result.status !== 0 || result.error) {
      const detail =
        result.error ??
        firstNonEmptyLine(result.stderr) ??
        `exit code ${String(result.status)}`;
      actions.push({ profile, action, ok: false, error: detail });
      err(`Error: profile ${profile}: ${detail}`);
      continue;
    }
    if (before.supported) {
      const after = queryInstalled(binary, profile, options.cwd, runner);
      const expected = action === "remove" ? false : true;
      if (after.supported && after.installed !== expected) {
        const error =
          action === "remove"
            ? "plugin still listed after uninstall"
            : "plugin not listed after update";
        actions.push({ profile, action, ok: false, error });
        err(`Error: profile ${profile}: ${error}.`);
        continue;
      }
    }
    actions.push({ profile, action, ok: true });
    out(
      `✓ ${DSH_PLUGIN_PACKAGE} ${action === "remove" ? "removed from" : "updated in"} profile ${profile}`,
    );
  }

  const ok = actions.every((entry) => entry.ok);
  if (ok) {
    out("");
    out("Restart dsh for the profile changes to load.");
  }
  return { ok, actions };
}

export function updateDshPlugin(options: DshLifecycleOptions): DshLifecycleResult {
  return runDshLifecycle("update", options);
}

export function uninstallDshPlugin(
  options: DshLifecycleOptions,
): DshLifecycleResult {
  return runDshLifecycle("remove", options);
}

export interface DshStatusOptions {
  cwd: string;
  json?: boolean;
  profiles?: readonly string[];
  probe?: boolean;
  runner?: DshRunner;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

export interface DshStatusEvidenceReport {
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
  reason?: string;
}

export interface DshStatusFeature {
  id: FeatureId;
  available: boolean;
  reason?: string;
}

export interface DshStatusReport {
  projectRoot: string | null;
  evidence: DshStatusEvidenceReport;
  adapter: {
    adapterId: string;
    status: string;
    harnessVersion: string | null;
    source: string;
    reason: string;
  };
  schemaDrift: { drift: boolean; reason?: string };
  features: DshStatusFeature[];
  host: { profile: string; installed: boolean; supported: boolean; error?: string }[];
}

export function collectDshStatusReport(
  options: DshStatusOptions,
): DshStatusReport {
  const projectRoot = findProjectRoot(options.cwd);
  const evidence = projectRoot
    ? readHostEvidence(projectRoot, "dsh")
    : null;
  const adapter = resolveAdapter(projectRoot ?? options.cwd, "dsh", {
    probe: options.probe !== false,
  });
  const driftReason = pluginDriftReason(evidence, adapter.adapterId);
  const ageMs = hostEvidenceAgeMs(evidence);
  const runner = options.runner ?? defaultDshRunner;
  const binary = resolveDshBinary();
  const host = [...(options.profiles ?? [])].map((profile) => {
    const result = queryInstalled(binary, profile, options.cwd, runner);
    return {
      profile,
      installed: result.installed,
      supported: result.supported,
      ...(result.error ? { error: result.error } : {}),
    };
  });

  return {
    projectRoot,
    evidence: evidenceReport(evidence, ageMs, driftReason),
    adapter: {
      adapterId: adapter.adapterId,
      status: adapter.status,
      harnessVersion: adapter.harnessVersion,
      source: adapter.source,
      reason: adapter.reason,
    },
    schemaDrift: {
      drift: driftReason !== null,
      ...(driftReason === null ? {} : { reason: driftReason }),
    },
    features: STATUS_FEATURES.map((feature) =>
      featureStatus("dsh", feature, {
        adapterId: adapter.adapterId,
        evidence,
      }),
    ),
    host,
  };
}

export function runDshStatusCommand(options: DshStatusOptions): number {
  const report = collectDshStatusReport(options);
  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  if (options.json) {
    out(JSON.stringify(report, null, 2));
    return 0;
  }

  out("Phronia dsh status");
  out(`Project: ${report.projectRoot ?? "(no .phronia project found)"}`);
  const evidence = report.evidence;
  if (evidence.present) {
    out(
      `Plugin: ${evidence.pluginId ?? DSH_PLUGIN_PACKAGE} ${evidence.version ?? "unknown"} (api ${evidence.apiVersion ?? "unknown"}, context schema ${evidence.contextSchemaVersion ?? "unknown"})`,
    );
    out(
      `Evidence: ${formatAge(evidence.ageMs)}${evidence.stale ? " (stale)" : ""}${evidence.events.length > 0 ? ` — ${evidence.events.join(", ")}` : ""}`,
    );
  } else {
    out(
      `Plugin: absent — run \`phronia dsh install --profile <name>\` to enable session and workflow context`,
    );
  }
  out(
    `Adapter: ${report.adapter.adapterId} (${report.adapter.status}, ${report.adapter.source})${report.adapter.harnessVersion ? ` harness ${report.adapter.harnessVersion}` : ""}`,
  );
  out(
    report.schemaDrift.drift
      ? `Schema: drift — ${report.schemaDrift.reason ?? "adapter/context mismatch"}`
      : "Schema: ok",
  );
  out("Features:");
  for (const feature of report.features) {
    out(
      `  ${feature.id.padEnd(24)} ${feature.available ? "ok" : `unavailable: ${feature.reason ?? "unknown"}`}`,
    );
  }
  for (const entry of report.host) {
    out(
      `Host profile ${entry.profile}: ${entry.installed ? "installed" : entry.supported ? "not installed" : "list unavailable"}${entry.error ? ` (${entry.error})` : ""}`,
    );
  }
  return 0;
}

export function runDshInstallCommand(options: DshInstallOptions): number {
  const result = installDshPlugin(options);
  return result.ok ? 0 : 1;
}

export function runDshUpdateCommand(options: DshLifecycleOptions): number {
  const result = updateDshPlugin(options);
  return result.ok ? 0 : 1;
}

export function runDshUninstallCommand(options: DshLifecycleOptions): number {
  const result = uninstallDshPlugin(options);
  return result.ok ? 0 : 1;
}

export interface DshInitOptions {
  cwd: string;
  tools: readonly string[];
  withDshPlugin?: boolean;
  profiles?: readonly string[];
  runner?: DshRunner;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/**
 * Init-side gate. This function is the only place `init` decides whether a
 * dsh profile may be touched:
 * - dsh not selected -> nothing;
 * - selected without `--with-dsh-plugin` -> print the explicit command only;
 * - selected with the opt-in -> run the same idempotent install path.
 */
export function handleDshInit(
  options: DshInitOptions,
): DshInstallResult | null {
  if (!options.tools.includes("dsh")) return null;
  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const profiles =
    options.profiles && options.profiles.length > 0
      ? [...options.profiles]
      : [DSH_DEFAULT_PROFILE];
  if (!options.withDshPlugin) {
    out("");
    out("Optional: enable automatic dsh session/workflow context per profile:");
    out(
      `  phronia dsh install ${profiles.map((profile) => `--profile ${profile}`).join(" ")}`,
    );
    out("  (or re-run init with --with-dsh-plugin to do it now)");
    return null;
  }
  return installDshPlugin({
    cwd: options.cwd,
    profiles,
    ...(options.runner ? { runner: options.runner } : {}),
    ...(options.err ? { err: options.err } : {}),
    out,
  });
}

/**
 * Update hint for `phronia update`: the project's evidence proves which
 * plugin version actually ran. A newer CLI means the profile plugin is stale.
 */
export function dshPluginUpdateHint(
  cwd: string,
  installedVersion: string,
): string | null {
  const projectRoot = findProjectRoot(cwd);
  if (!projectRoot) return null;
  const evidence = readHostEvidence(projectRoot, "dsh");
  if (!evidence) return null;
  if (compareVersions(installedVersion, evidence.plugin.version) <= 0) {
    return null;
  }
  return `@phronia/dsh evidence is ${evidence.plugin.version}; reinstall the profile plugin with \`phronia dsh install --profile <name>\` to match ${installedVersion}.`;
}

function queryInstalled(
  binary: string,
  profile: string,
  cwd: string,
  runner: DshRunner,
): { installed: boolean; supported: boolean; error?: string } {
  const result = runner(binary, ["plugin", "--profile", profile, "list"], {
    cwd,
    timeoutMs: 10_000,
  });
  if (result.error) {
    return { installed: false, supported: false, error: result.error };
  }
  if (result.status !== 0) {
    return {
      installed: false,
      supported: false,
      ...(firstNonEmptyLine(result.stderr)
        ? { error: firstNonEmptyLine(result.stderr) ?? undefined }
        : {}),
    };
  }
  const combined = `${result.stdout}\n${result.stderr}`;
  return {
    installed: combined.includes(DSH_PLUGIN_PACKAGE),
    supported: true,
  };
}

function resolveDshBinary(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.DSH_BIN?.trim();
  return explicit && explicit.length > 0 ? explicit : "dsh";
}

function normalizeProfiles(
  profiles: readonly string[],
  err: (line: string) => void,
): string[] | null {
  const normalized = [...new Set(profiles.map((profile) => profile.trim()))].filter(
    (profile) => profile.length > 0,
  );
  if (normalized.length === 0) {
    err("Error: at least one --profile is required.");
    return null;
  }
  return normalized;
}

function evidenceReport(
  evidence: RuntimeHostEvidence | null,
  ageMs: number | null,
  driftReason: string | null,
): DshStatusEvidenceReport {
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
    };
  }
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
    schemaDrift: driftReason !== null,
    ...(driftReason === null ? {} : { reason: driftReason }),
  };
}

function pluginDriftReason(
  evidence: RuntimeHostEvidence | null,
  adapterId: string,
): string | null {
  if (!evidence) return null;
  if (evidence.plugin.contextSchemaVersion !== CONTEXT_SCHEMA_VERSION) {
    return `plugin evidence context schema ${evidence.plugin.contextSchemaVersion}, expected ${CONTEXT_SCHEMA_VERSION}`;
  }
  if (evidence.adapterId !== adapterId) {
    return `plugin evidence reports ${evidence.adapterId}, expected ${adapterId}`;
  }
  return null;
}

function firstNonEmptyLine(text: string): string | null {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? null
  );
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
