/**
 * Utility commands.
 *
 * Registered only when the host exposes `ctx.commands`. Every command sets
 * `recordInput: false`, rejects unexpected arguments/attachments, and returns
 * UI text only — no model message. State-changing decisions stay in the
 * project CLI/scripts; these commands summarize or invoke read-only surfaces.
 */

import fs from "node:fs";
import path from "node:path";
import {
  defaultExecFile,
  findProjectRoot,
  resolveCli,
  scrubEnv,
} from "./context-bridge.js";
import type { ResolvedDshPluginConfig } from "./config.js";
import { diagnostic, type DiagnosticSink } from "./diagnostics.js";
import {
  asRecord,
  sessionIdFromPayload,
  stringValue,
} from "./payload.js";
import { cwdOf, liveCwdOf } from "./session-gate.js";
import type { DisposableLike } from "./tools.js";

export type DshCommandResult =
  | { kind: "success"; text?: string }
  | { kind: "error"; text: string };

export type DshCommandHandlerResult = string | DshCommandResult;

export interface DshCommandDefinition {
  name: string;
  description: string;
  /** Keep empty invocations out of the durable model log. */
  recordInput: false;
  handler: (
    context?: unknown,
  ) => Promise<DshCommandHandlerResult> | DshCommandHandlerResult;
}

export interface DshCommandsService {
  register?: (definition: DshCommandDefinition) => DisposableLike;
}

export interface CommandHost extends DiagnosticSink {
  commands?: DshCommandsService;
}

export interface CommandRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    input?: string;
    env: Record<string, string>;
    timeoutMs: number;
  },
) => Promise<CommandRunResult>;

export interface CommandDeps {
  run?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  /** Resolve the live session directory; defaults to payload/header metadata. */
  resolveCwd?: (context: unknown) => string | null;
  /** v3 command handlers return CommandResult instead of text. */
  commandResultEnvelope?: boolean;
}

export const COMMAND_NAMES = {
  status: "phronia-status",
  finish: "phronia-finish",
  doctor: "phronia-doctor",
} as const;

const DEFAULT_RUN: CommandRunner = async (file, args, options) => {
  const result = await defaultExecFile({
    file,
    args,
    cwd: options.cwd,
    input: options.input ?? "",
    env: options.env,
    timeoutMs: options.timeoutMs,
  });
  return {
    ok: !result.error,
    stdout: result.stdout,
    stderr: result.stderr,
  };
};

export function createCommandDefinitions(
  config: ResolvedDshPluginConfig,
  deps: CommandDeps = {},
): DshCommandDefinition[] {
  const run = deps.run ?? DEFAULT_RUN;
  const env = deps.env ?? process.env;
  const resolveCwd = deps.resolveCwd ?? cwdOf;

  return [
    {
      name: COMMAND_NAMES.status,
      description: "Show the active Phronia task and working-tree status (read-only)",
      recordInput: false,
      handler: async (context) =>
        statusCommand(context, config, { run, env, resolveCwd }),
    },
    {
      name: COMMAND_NAMES.finish,
      description: "Show the read-only Phronia completion checklist (does not clear the task)",
      recordInput: false,
      handler: async (context) =>
        finishCommand(context, config, { run, env, resolveCwd }),
    },
    {
      name: COMMAND_NAMES.doctor,
      description: "Report dsh plugin evidence; --fix repairs project dsh templates only",
      recordInput: false,
      handler: async (context) =>
        doctorCommand(context, config, { run, env, resolveCwd }),
    },
  ];
}

export function registerCommands(
  host: CommandHost,
  config: ResolvedDshPluginConfig,
  deps: CommandDeps = {},
): (() => void) | null {
  if (typeof host.commands?.register !== "function") return null;
  const disposers: (() => void)[] = [];
  const commandDeps: CommandDeps = deps.resolveCwd
    ? deps
    : { ...deps, resolveCwd: (context) => liveCwdOf(host, context) };
  for (const definition of createCommandDefinitions(config, commandDeps)) {
    const adaptResult = deps.commandResultEnvelope !== false;
    const registered = adaptResult
      ? {
          ...definition,
          handler: async (
            context?: unknown,
          ): Promise<DshCommandHandlerResult> => {
            const result = await definition.handler(context);
            const envelope =
              deps.commandResultEnvelope === true ||
              isStructuredCommandInvocation(context);
            return envelope && typeof result === "string"
              ? { kind: "success", text: result }
              : result;
          },
        }
      : definition;
    const disposable = host.commands.register(registered);
    if (typeof disposable === "function") disposers.push(disposable);
    else if (disposable && typeof disposable.dispose === "function") {
      disposers.push(() => disposable.dispose?.());
    }
  }
  return () => {
    for (const dispose of disposers) dispose();
  };
}

function isStructuredCommandInvocation(context: unknown): boolean {
  const record = asRecord(context);
  return (
    typeof record?.commandId === "string" &&
    typeof record.rawInput === "string"
  );
}

interface Invocation {
  sessionId: string | null;
  cwd: string | null;
  args: string[];
  attachments: number;
  projectRoot: string | null;
}

function readInvocation(
  context: unknown,
  config: ResolvedDshPluginConfig,
  resolveCwd: (context: unknown) => string | null,
): Invocation {
  const record = asRecord(context) ?? {};
  const cwd = resolveCwd(context);
  return {
    sessionId: sessionIdFromPayload(record),
    cwd,
    args: stringArgs(
      record.args ?? record.arguments ?? record.rawInput ?? record.input,
    ),
    attachments: attachmentCount(record),
    projectRoot:
      cwd === null ? null : findProjectRoot(cwd, config.projectMarkers),
  };
}

function stringArgs(value: unknown): string[] {
  if (typeof value === "string") {
    return value
      .split(/\s+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0);
}

function attachmentCount(record: Record<string, unknown>): number {
  for (const key of ["attachments", "files", "images"]) {
    const value = record[key];
    if (Array.isArray(value)) return value.length;
  }
  return 0;
}

async function statusCommand(
  context: unknown,
  config: ResolvedDshPluginConfig,
  deps: Required<Pick<CommandDeps, "run" | "env" | "resolveCwd">>,
): Promise<string> {
  const invocation = readInvocation(context, config, deps.resolveCwd);
  if (invocation.attachments > 0 || invocation.args.length > 0) {
    return `${COMMAND_NAMES.status}: takes no arguments or attachments.`;
  }
  const task = await readActiveTask(invocation, config, deps);
  if (!task.ok) return task.text;
  const git = await gitStatus(invocation, deps);
  return [
    "Phronia status",
    `Active task: ${task.taskPath ?? "(none)"}`,
    `Task status: ${task.taskStatus ?? "(unknown)"}`,
    `Source: ${task.source ?? "(unknown)"}`,
    git,
  ].join("\n");
}

async function finishCommand(
  context: unknown,
  config: ResolvedDshPluginConfig,
  deps: Required<Pick<CommandDeps, "run" | "env" | "resolveCwd">>,
): Promise<string> {
  const invocation = readInvocation(context, config, deps.resolveCwd);
  if (invocation.attachments > 0 || invocation.args.length > 0) {
    return `${COMMAND_NAMES.finish}: takes no arguments or attachments.`;
  }
  const task = await readActiveTask(invocation, config, deps);
  if (!task.ok) return task.text;
  const git = await gitStatus(invocation, deps);
  if (task.taskPath === null) {
    return "Phronia finish: no active task. This command does not clear state.";
  }
  return [
    "Phronia finish checklist (read-only)",
    `Active task: ${task.taskPath}`,
    `Task status: ${task.taskStatus ?? "(unknown)"}`,
    git,
    "Required before finishing:",
    "- Last 2.2 runs full-scope phronia-check",
    "- Spec delta recorded (or no spec change)",
    "- Commit inside the task worktree",
    "- `phronia task integrate <ref>` succeeds",
    "- Then run `/phronia:finish-work`",
    "This command does not clear the active task.",
  ].join("\n");
}

async function doctorCommand(
  context: unknown,
  config: ResolvedDshPluginConfig,
  deps: Required<Pick<CommandDeps, "run" | "env" | "resolveCwd">>,
): Promise<string> {
  const invocation = readInvocation(context, config, deps.resolveCwd);
  if (invocation.attachments > 0) {
    return `${COMMAND_NAMES.doctor}: takes no attachments.`;
  }
  const allowed = new Set(["--check", "--fix"]);
  const unexpected = invocation.args.filter((arg) => !allowed.has(arg));
  if (unexpected.length > 0) {
    return `${COMMAND_NAMES.doctor}: unknown argument(s): ${unexpected.join(" ")}. Use --check or --fix.`;
  }
  if (!invocation.projectRoot) {
    return "Phronia doctor: no .phronia project root found from the session cwd.";
  }
  const cli = resolveCli(invocation.projectRoot, {
    cliPath: config.cliPath,
    env: deps.env,
  });
  if (!cli) return "Phronia doctor: phronia CLI not found.";
  const fix = invocation.args.includes("--fix");
  const check = invocation.args.includes("--check");
  const result = await deps.run(
    cli,
    [
      "doctor",
      "--platform",
      "dsh",
      ...(fix ? [] : ["--no-fix"]),
      ...(check ? ["--check"] : []),
    ],
    {
      cwd: invocation.projectRoot,
      env: scrubEnv(deps.env),
      timeoutMs: config.timeoutMs,
    },
  );
  if (!result.ok) {
    return `Phronia doctor failed: ${safeError(result)}`;
  }
  const text = result.stdout.trim();
  return text.length > 0
    ? `Phronia doctor (dsh)\n${text}`
    : "Phronia doctor produced no output.";
}

interface ActiveTaskReport {
  ok: true;
  taskPath: string | null;
  taskStatus: string | null;
  source: string | null;
}

interface ActiveTaskError {
  ok: false;
  text: string;
}

async function readActiveTask(
  invocation: Invocation,
  config: ResolvedDshPluginConfig,
  deps: Required<Pick<CommandDeps, "run" | "env" | "resolveCwd">>,
): Promise<ActiveTaskReport | ActiveTaskError> {
  if (!invocation.projectRoot) {
    return {
      ok: false,
      text: "Phronia: no .phronia project root found from the session cwd.",
    };
  }
  const cli = resolveCli(invocation.projectRoot, {
    cliPath: config.cliPath,
    env: deps.env,
  });
  if (!cli) {
    return {
      ok: false,
      text: "Phronia: CLI not found (set PHRONIA_CLI_PATH or install phronia in the project).",
    };
  }
  const result = await deps.run(
    cli,
    [
      "context",
      "--event",
      "user-prompt",
      "--platform",
      "dsh",
      "--project-root",
      invocation.projectRoot,
      "--input",
      "-",
      "--json",
    ],
    {
      cwd: invocation.projectRoot,
      input: JSON.stringify({
        ...(invocation.sessionId ? { session_id: invocation.sessionId } : {}),
        ...(invocation.cwd === null ? {} : { cwd: invocation.cwd }),
      }),
      env: scrubEnv(deps.env),
      timeoutMs: config.timeoutMs,
    },
  );
  if (!result.ok) {
    return { ok: false, text: `Phronia status failed: ${safeError(result)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { ok: false, text: "Phronia status failed: invalid context JSON." };
  }
  const response = asRecord(parsed);
  const session = asRecord(response?.session);
  const taskPath = stringValue(session?.task);
  return {
    ok: true,
    taskPath,
    taskStatus: taskPath ? readTaskStatus(invocation.projectRoot, taskPath) : null,
    source: stringValue(session?.taskSource) ?? stringValue(session?.keySource),
  };
}

function readTaskStatus(root: string, taskPath: string): string | null {
  try {
    const taskJson = path.isAbsolute(taskPath)
      ? path.join(taskPath, "task.json")
      : path.join(root, taskPath, "task.json");
    const raw = JSON.parse(fs.readFileSync(taskJson, "utf8")) as unknown;
    return stringValue(asRecord(raw)?.status);
  } catch {
    return null;
  }
}

async function gitStatus(
  invocation: Invocation,
  deps: Required<Pick<CommandDeps, "run" | "env" | "resolveCwd">>,
): Promise<string> {
  if (!invocation.projectRoot) return "Git: unavailable (no project root)";
  const result = await deps.run("git", ["status", "--short"], {
    cwd: invocation.projectRoot,
    env: scrubEnv(deps.env),
    timeoutMs: 10_000,
  });
  if (!result.ok) return "Git: unavailable";
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "Git: clean";
  return ["Git:", ...lines.map((line) => `  ${line}`)].join("\n");
}

function safeError(result: CommandRunResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  return text.length > 0 ? text : "command failed";
}

/** Emit one diagnostic when the commands service is absent. */
export function diagnoseMissingCommands(host: DiagnosticSink): void {
  diagnostic(host, "commands are unavailable; /phronia-* commands are not registered");
}
