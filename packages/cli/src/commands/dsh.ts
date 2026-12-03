/**
 * `phronia dsh` — explicit DeepSeek Harness profile lifecycle.
 *
 * Installing into a dsh profile is a host write, not a project write, so it is
 * never implicit. `phronia init --dsh` only prints the command;
 * `--with-dsh-plugin` opts into running it. `phronia dsh install` is
 * idempotent: an already-present plugin is updated, not duplicated.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CONTEXT_SCHEMA_VERSION,
  featureStatus,
  findProjectRoot,
  hostEvidenceAgeMs,
  HOST_EVIDENCE_STALE_MS,
  isHostEvidenceStale,
  isUnknownDshAdapterId,
  readHostEvidence,
  type FeatureId,
  type RuntimeHostEvidence,
} from "@phronia/core";
import { resolveAdapter } from "../platform/selection.js";
import { compareVersions } from "../utils/compare-versions.js";

export const DSH_PLUGIN_PACKAGE = "@phronia/dsh";
export const DSH_DEFAULT_PROFILE = "web";
export const DSH_HOME_ENV = "DSH_HOME";

const DSH_HOME_DIR_NAME = ".dsh";
const PROFILE_DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
] as const;
const DSH_PLUGIN_VERSION_URLS = [
  `https://registry.npmjs.org/${encodeURIComponent(DSH_PLUGIN_PACKAGE)}/latest`,
  `https://registry.npmmirror.com/${encodeURIComponent(DSH_PLUGIN_PACKAGE)}/latest`,
];

export interface DshProfileInfo {
  profile: string;
  dir: string;
  declared: boolean;
  spec: string | null;
  installedVersion: string | null;
}

export interface DshDiscoveryOptions {
  /** OS home directory; tests inject a temp dir. */
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}

export function dshHomePath(options: DshDiscoveryOptions = {}): string {
  const env = options.env ?? process.env;
  const explicit = env[DSH_HOME_ENV]?.trim();
  if (explicit) return path.resolve(explicit);
  return path.join(options.homeDir ?? os.homedir(), DSH_HOME_DIR_NAME);
}

/**
 * Read `$DSH_HOME/profiles/<name>/package.json` without spawning dsh. A profile is
 * Phronia-enabled when its manifest declares `@phronia/dsh` in any dependency
 * field; unreadable or unrelated profiles are omitted, never fatal.
 */
export function discoverDshProfiles(
  options: DshDiscoveryOptions = {},
): DshProfileInfo[] {
  const profilesRoot = path.join(dshHomePath(options), "profiles");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(profilesRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const profiles: DshProfileInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dir = path.join(profilesRoot, entry.name);
    const manifest = readJsonObject(path.join(dir, "package.json"));
    if (!manifest) continue;
    const dependency = pluginDependencyOf(manifest);
    profiles.push({
      profile: entry.name,
      dir,
      declared: dependency.declared,
      spec: dependency.spec,
      installedVersion: readInstalledPluginVersion(dir),
    });
  }
  return profiles.sort((a, b) => a.profile.localeCompare(b.profile));
}

export type DshTargetPurpose =
  | "install"
  | "update"
  | "uninstall"
  | "status"
  | "check";

export interface DshTargetOptions extends DshDiscoveryOptions {
  purpose: DshTargetPurpose;
  profiles?: readonly string[];
  all?: boolean;
  err?: (line: string) => void;
}

/**
 * Resolve which profiles a command acts on.
 *
 * - explicit `--profile` wins and is passed through unchanged;
 * - `--all` means every profile under the dsh home;
 * - no flags means every profile that already declares the plugin, except for
 *   `status` / `check` where an empty result is a valid answer.
 */
export function resolveDshTargets(options: DshTargetOptions): string[] | null {
  const err = options.err ?? ((line: string) => process.stderr.write(`${line}\n`));
  const explicit = normalizeProfileNames(options.profiles ?? []);
  if (explicit.length > 0) {
    if (options.all) {
      err("Error: --all cannot be combined with --profile.");
      return null;
    }
    return explicit;
  }

  const discovered = discoverDshProfiles(options);
  const candidates = options.all
    ? discovered
    : discovered.filter((profile) => profile.declared);
  if (candidates.length > 0) {
    return candidates.map((profile) => profile.profile);
  }

  const profilesRoot = path.join(dshHomePath(options), "profiles");
  if (options.purpose === "status" || options.purpose === "check") {
    return [];
  }
  if (options.all) {
    err(`Error: no dsh profiles found under ${profilesRoot}.`);
    return null;
  }
  err(
    `Error: no dsh profile declares ${DSH_PLUGIN_PACKAGE} under ${profilesRoot}. Pass --profile <name>, or --all to target every profile.`,
  );
  return null;
}

/**
 * dsh reserves this profile name for the Electron application: its CLI
 * launcher refuses every `--profile desktop` invocation by name
 * (`rejectElectronProfile` in dsh `apps/cli/src/args.ts`). Ownership is a
 * name contract, not something to infer from an error message.
 */
export const DSH_APP_MANAGED_PROFILE = "desktop";

export type DshProfileManagement = "cli" | "app";

export function isAppManagedDshProfile(profile: string): boolean {
  return profile.trim().toLowerCase() === DSH_APP_MANAGED_PROFILE;
}

export function dshProfileManagement(profile: string): DshProfileManagement {
  return isAppManagedDshProfile(profile) ? "app" : "cli";
}

export type DshAppManagedSkip = "app-managed";

export interface DshTargetPlan {
  runnable: string[];
  skipped: { profile: string; reason: DshAppManagedSkip }[];
  rejected: { profile: string; reason: DshAppManagedSkip }[];
}

/**
 * Split resolved targets into writable profiles and the app-owned profile.
 *
 * An auto-discovered app-owned profile is skipped: a bulk update must not fail
 * because one profile belongs to the desktop app. An explicitly requested one
 * is rejected: the caller asked for something the CLI cannot do and needs the
 * guidance, not a silent no-op.
 */
export function planDshTargets(
  targets: readonly string[],
  explicitProfiles: ReadonlySet<string>,
): DshTargetPlan {
  const plan: DshTargetPlan = { runnable: [], skipped: [], rejected: [] };
  for (const profile of targets) {
    if (!isAppManagedDshProfile(profile)) {
      plan.runnable.push(profile);
      continue;
    }
    if (explicitProfiles.has(profile)) {
      plan.rejected.push({ profile, reason: "app-managed" });
    } else {
      plan.skipped.push({ profile, reason: "app-managed" });
    }
  }
  return plan;
}

function appManagedGuidance(profile: string): string {
  return `profile "${profile}" is managed by the DeepSeek Harness desktop app; install, update, or remove ${DSH_PLUGIN_PACKAGE} from Plugins in the app, not from the CLI.`;
}

function reportAppManagedSkip(profile: string, out: (line: string) => void): void {
  out(
    `- ${profile}: skipped (managed by the desktop app; install, update, or remove ${DSH_PLUGIN_PACKAGE} from Plugins)`,
  );
}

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

export interface DshInstallOptions extends DshDiscoveryOptions {
  cwd: string;
  profiles?: readonly string[];
  all?: boolean;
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
  skipped?: DshAppManagedSkip;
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
  const profiles = resolveDshTargets({
    purpose: "install",
    profiles: options.profiles ?? [],
    all: options.all === true,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    ...(options.env === undefined ? {} : { env: options.env }),
    err,
  });
  if (!profiles) {
    return { ok: false, actions: [] };
  }

  const explicit = new Set(normalizeProfileNames(options.profiles ?? []));
  const plan = planDshTargets(profiles, explicit);
  const declared = new Set(
    discoverDshProfiles(options)
      .filter((profile) => profile.declared)
      .map((profile) => profile.profile),
  );
  const skippedAction = (profile: string): "add" | "update" =>
    declared.has(profile) ? "update" : "add";

  if (options.dryRun) {
    const actions: DshInstallAction[] = [];
    for (const profile of profiles) {
      if (isAppManagedDshProfile(profile)) {
        const action = skippedAction(profile);
        if (explicit.has(profile)) {
          const message = appManagedGuidance(profile);
          err(`Error: ${message}`);
          actions.push({ profile, action, ok: false, error: message });
        } else {
          reportAppManagedSkip(profile, out);
          actions.push({
            profile,
            action,
            ok: true,
            skipped: "app-managed",
          });
        }
        continue;
      }
      out(`would run: dsh plugin --profile ${profile} add ${DSH_PLUGIN_PACKAGE}`);
      actions.push({ profile, action: "add", ok: true });
    }
    out("Dry run: no profile was modified.");
    return { ok: actions.every((action) => action.ok), actions };
  }

  const binary = resolveDshBinary();
  if (plan.runnable.length > 0) {
    const probe = runner(binary, ["--version"], {
      cwd: options.cwd,
      timeoutMs: 5_000,
    });
    if (probe.error) {
      err(
        `Error: dsh is not available (${probe.error}). Install dsh or set DSH_BIN.`,
      );
      return { ok: false, actions: [] };
    }
  }

  const actions: DshInstallAction[] = [];
  for (const profile of profiles) {
    if (isAppManagedDshProfile(profile)) {
      const action = skippedAction(profile);
      if (explicit.has(profile)) {
        const message = appManagedGuidance(profile);
        actions.push({ profile, action, ok: false, error: message });
        err(`Error: ${message}`);
      } else {
        reportAppManagedSkip(profile, out);
        actions.push({
          profile,
          action,
          ok: true,
          skipped: "app-managed",
        });
      }
      continue;
    }

    const before = queryInstalled(binary, profile, options.cwd, runner);
    const action: "add" | "update" =
      before.installed && !options.force ? "update" : "add";
    // `--latest` lets pnpm escape the manifest's caret range, otherwise a
    // CalVer bump (2612 -> 2613) never reaches an installed profile.
    const args = [
      "plugin",
      "--profile",
      profile,
      action,
      ...(action === "update" ? ["--latest"] : []),
      DSH_PLUGIN_PACKAGE,
    ];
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
  if (ok && actions.some((action) => action.skipped === undefined)) {
    out("");
    out("Restart dsh for the profile changes to load.");
    out(`Then run: phronia dsh status`);
  }
  return { ok, actions };
}

export interface DshLifecycleOptions extends DshDiscoveryOptions {
  cwd: string;
  profiles?: readonly string[];
  all?: boolean;
  dryRun?: boolean;
  runner?: DshRunner;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

export interface DshLifecycleAction {
  profile: string;
  action: "update" | "remove";
  ok: boolean;
  skipped?: DshAppManagedSkip;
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
  const profiles = resolveDshTargets({
    purpose: action === "update" ? "update" : "uninstall",
    profiles: options.profiles ?? [],
    all: options.all === true,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    ...(options.env === undefined ? {} : { env: options.env }),
    err,
  });
  if (!profiles) {
    return { ok: false, actions: [] };
  }

  const explicit = new Set(normalizeProfileNames(options.profiles ?? []));
  const plan = planDshTargets(profiles, explicit);
  const latestFlag = action === "update" ? " --latest" : "";
  if (options.dryRun) {
    const actions: DshLifecycleAction[] = [];
    for (const profile of profiles) {
      if (isAppManagedDshProfile(profile)) {
        if (explicit.has(profile)) {
          const message = appManagedGuidance(profile);
          err(`Error: ${message}`);
          actions.push({ profile, action, ok: false, error: message });
        } else {
          reportAppManagedSkip(profile, out);
          actions.push({
            profile,
            action,
            ok: true,
            skipped: "app-managed",
          });
        }
        continue;
      }
      out(
        `would run: dsh plugin --profile ${profile} ${action}${latestFlag} ${DSH_PLUGIN_PACKAGE}`,
      );
      actions.push({ profile, action, ok: true });
    }
    out("Dry run: no profile was modified.");
    return { ok: actions.every((entry) => entry.ok), actions };
  }

  const binary = resolveDshBinary();
  if (plan.runnable.length > 0) {
    const probe = runner(binary, ["--version"], {
      cwd: options.cwd,
      timeoutMs: 5_000,
    });
    if (probe.error) {
      err(
        `Error: dsh is not available (${probe.error}). Install dsh or set DSH_BIN.`,
      );
      return { ok: false, actions: [] };
    }
  }

  const actions: DshLifecycleAction[] = [];
  for (const profile of profiles) {
    if (isAppManagedDshProfile(profile)) {
      if (explicit.has(profile)) {
        const message = appManagedGuidance(profile);
        actions.push({ profile, action, ok: false, error: message });
        err(`Error: ${message}`);
      } else {
        reportAppManagedSkip(profile, out);
        actions.push({
          profile,
          action,
          ok: true,
          skipped: "app-managed",
        });
      }
      continue;
    }

    const before = queryInstalled(binary, profile, options.cwd, runner);
    const args = [
      "plugin",
      "--profile",
      profile,
      action,
      ...(action === "update" ? ["--latest"] : []),
      DSH_PLUGIN_PACKAGE,
    ];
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
  if (ok && actions.some((entry) => entry.skipped === undefined)) {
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

export interface DshStatusOptions extends DshDiscoveryOptions {
  cwd: string;
  json?: boolean;
  profiles?: readonly string[];
  all?: boolean;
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
  /** True when the plugin recorded no adapter identity (`dsh@unknown`). */
  adapterUnknown: boolean;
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
  host: {
    profile: string;
    installed: boolean;
    supported: boolean;
    declared: boolean;
    management: DshProfileManagement;
    spec: string | null;
    installedVersion: string | null;
    error?: string;
  }[];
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
  const discovered = discoverDshProfiles(options);
  const discoveredByName = new Map(
    discovered.map((profile) => [profile.profile, profile]),
  );
  const targets =
    options.profiles && options.profiles.length > 0
      ? [...options.profiles]
      : (options.all ? discovered : discovered.filter((profile) => profile.declared)).map(
          (profile) => profile.profile,
        );
  const host = targets.map((profile) => {
    const info = discoveredByName.get(profile);
    const declared = info?.declared ?? false;
    const installedVersion = info?.installedVersion ?? null;
    if (isAppManagedDshProfile(profile)) {
      // dsh refuses every CLI call for this profile by name; reading the
      // manifest is the only truthful answer, and no spawn is wasted.
      return {
        profile,
        installed: installedVersion !== null,
        supported: true,
        declared,
        management: "app" as const,
        spec: info?.spec ?? null,
        installedVersion,
      };
    }
    const result = queryInstalled(binary, profile, options.cwd, runner);
    return {
      profile,
      installed: result.installed,
      supported: result.supported,
      declared,
      management: "cli" as const,
      spec: info?.spec ?? null,
      installedVersion,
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
      `Plugin: absent — run \`phronia dsh install --all\` (or \`--profile <name>\`) to enable session and workflow context`,
    );
  }
  out(
    `Adapter: ${report.adapter.adapterId} (${report.adapter.status}, ${report.adapter.source})${report.adapter.harnessVersion ? ` harness ${report.adapter.harnessVersion}` : ""}`,
  );
  if (evidence.present && evidence.adapterUnknown) {
    out(
      "Evidence identity: unknown (the plugin could not resolve the harness version; capability events still apply)",
    );
  }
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
    const version = entry.installedVersion ? ` ${entry.installedVersion}` : "";
    if (entry.management === "app") {
      out(
        `Host profile ${entry.profile}: ${entry.installed ? `installed${version}` : "not installed"} (managed by the desktop app; update from Plugins)`,
      );
      continue;
    }
    out(
      `Host profile ${entry.profile}: ${entry.installed ? `installed${version}` : entry.supported ? "not installed" : "list unavailable"}${entry.error ? ` (${entry.error})` : ""}`,
    );
  }
  return 0;
}

export type DshVersionFetcher = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export interface DshVersionFetchOptions {
  fetcher?: DshVersionFetcher;
  timeoutMs?: number;
}

/**
 * Latest published `@phronia/dsh`, npm first and the npmmirror fallback
 * second. Returns null when both fail; callers treat that as unknown, not as
 * "up to date".
 */
export async function fetchLatestDshPluginVersion(
  options: DshVersionFetchOptions = {},
): Promise<string | null> {
  const fetcher: DshVersionFetcher =
    options.fetcher ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 8_000;
  for (const url of DSH_PLUGIN_VERSION_URLS) {
    try {
      const response = await fetcher(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) continue;
      const body: unknown = await response.json();
      const version = isRecord(body) ? body.version : undefined;
      if (typeof version === "string" && version.length > 0) return version;
    } catch {
      // fall through to the next registry
    }
  }
  return null;
}

export interface DshCheckEntry {
  profile: string;
  management: DshProfileManagement;
  installedVersion: string | null;
  latestVersion: string | null;
  status: "current" | "outdated" | "not-installed" | "unknown";
}

export interface DshCheckReport {
  dshHome: string;
  latestVersion: string | null;
  profiles: DshCheckEntry[];
}

export interface DshCheckOptions extends DshDiscoveryOptions {
  profiles?: readonly string[];
  all?: boolean;
  json?: boolean;
  fetcher?: DshVersionFetcher;
  timeoutMs?: number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/** Read-only update check: no `dsh` spawn, no profile write. */
export async function collectDshCheckReport(
  options: DshCheckOptions,
): Promise<DshCheckReport | null> {
  const targets = resolveDshTargets({
    purpose: "check",
    profiles: options.profiles ?? [],
    all: options.all === true,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.err === undefined ? {} : { err: options.err }),
  });
  if (!targets) return null;

  const latestVersion = await fetchLatestDshPluginVersion({
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  const discoveredByName = new Map(
    discoverDshProfiles(options).map((profile) => [profile.profile, profile]),
  );

  const profiles = targets.map((profile): DshCheckEntry => {
    const installedVersion = discoveredByName.get(profile)?.installedVersion ?? null;
    const status =
      installedVersion === null
        ? "not-installed"
        : latestVersion === null
          ? "unknown"
          : compareVersions(latestVersion, installedVersion) > 0
            ? "outdated"
            : "current";
    return {
      profile,
      management: dshProfileManagement(profile),
      installedVersion,
      latestVersion,
      status,
    };
  });

  return { dshHome: dshHomePath(options), latestVersion, profiles };
}

export async function runDshCheckCommand(
  options: DshCheckOptions,
): Promise<number> {
  const report = await collectDshCheckReport(options);
  if (!report) return 1;
  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const outdated = report.profiles.filter((entry) => entry.status === "outdated");

  if (options.json) {
    out(JSON.stringify(report, null, 2));
    return outdated.length > 0 ? 1 : 0;
  }

  out("Phronia dsh plugin check");
  out(`dsh home: ${report.dshHome}`);
  out(`Latest published: ${report.latestVersion ?? "unavailable (offline or registry error)"}`);
  if (report.profiles.length === 0) {
    out("No dsh profiles to check.");
    return 0;
  }
  for (const entry of report.profiles) {
    const installed = entry.installedVersion ?? "not installed";
    const management = entry.management === "app" ? "  (desktop app)" : "";
    out(
      `  ${entry.profile.padEnd(16)} ${installed.padEnd(16)} ${entry.status}${management}`,
    );
  }
  if (outdated.length > 0) {
    out("");
    out(`${outdated.length} profile(s) outdated. Run: phronia dsh update`);
    return 1;
  }
  out("");
  out("All checked profiles are current.");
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
  return `@phronia/dsh evidence is ${evidence.plugin.version}; run \`phronia dsh update\` to bring every Phronia-enabled profile to ${installedVersion}.`;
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

function normalizeProfileNames(profiles: readonly string[]): string[] {
  return [...new Set(profiles.map((profile) => profile.trim()))].filter(
    (profile) => profile.length > 0,
  );
}

function pluginDependencyOf(manifest: Record<string, unknown>): {
  declared: boolean;
  spec: string | null;
} {
  for (const field of PROFILE_DEPENDENCY_FIELDS) {
    const dependencies = manifest[field];
    if (!isRecord(dependencies)) continue;
    if (!Object.prototype.hasOwnProperty.call(dependencies, DSH_PLUGIN_PACKAGE)) {
      continue;
    }
    const value = dependencies[DSH_PLUGIN_PACKAGE];
    return { declared: true, spec: typeof value === "string" ? value : null };
  }
  return { declared: false, spec: null };
}

function readInstalledPluginVersion(profileDir: string): string | null {
  const manifest = readJsonObject(
    path.join(profileDir, "node_modules", DSH_PLUGIN_PACKAGE, "package.json"),
  );
  const version = manifest?.version;
  return typeof version === "string" && version.length > 0 ? version : null;
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
      adapterUnknown: false,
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
    adapterUnknown: isUnknownDshAdapterId(evidence.adapterId),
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
  // An absent identity claim is not a contradiction: the events remain runtime
  // facts. Only a known, different adapter is schema drift.
  if (isUnknownDshAdapterId(evidence.adapterId)) return null;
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
