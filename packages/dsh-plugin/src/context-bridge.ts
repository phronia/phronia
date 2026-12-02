/**
 * Context CLI bridge.
 *
 * The plugin never imports `@phronia/core` at runtime. It shells out to the
 * project's `phronia context --json` with `execFile` (argv only, no shell), a
 * scrubbed environment, and a bounded timeout. The project CLI owns the
 * context contract and workflow logic.
 *
 * Contract-replay note: the established CLI interface takes `--event`,
 * `--platform`, `--project-root` (and optionally `--adapter`) flags and reads
 * the *raw harness payload* on stdin. `buildContextRequest` still constructs
 * the versioned `ContextRequest` object so the plugin has one source for the
 * event/platform/session facts; the raw input is the request's `input` field.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DshContextResponse } from "./messages.js";

export type DshContextEvent = "session-start" | "user-prompt" | "subagent-spawn";

export interface DshContextRequest {
  schemaVersion: 1;
  event: DshContextEvent;
  platform: {
    id: "dsh";
    harnessVersion?: string | null;
    adapterId?: string | null;
  };
  projectRoot: string;
  input: Record<string, unknown>;
  hints: {
    sessionId: string;
    parentSessionId?: string;
    cwd: string;
    prompt?: string;
    agentType?: string;
    taskRef?: string | null;
    toolName?: string;
    allowSingleSessionFallback: boolean;
  };
}

export interface ContextBridgeOptions {
  event: DshContextEvent;
  projectRoot: string;
  sessionId: string;
  parentSessionId?: string | null;
  cwd: string;
  prompt?: string | null;
  agentType?: string | null;
  taskRef?: string | null;
  toolName?: string | null;
  allowSingleSessionFallback?: boolean;
  harnessVersion?: string | null;
  adapterId?: string | null;
  step?: number | null;
  cliPath?: string | null;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ExecFileResult {
  stdout: string;
  stderr: string;
  error?: string;
}

export interface ExecFileInvocation {
  file: string;
  args: readonly string[];
  cwd: string;
  input: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type ExecFileFn = (
  invocation: ExecFileInvocation,
) => Promise<ExecFileResult> | ExecFileResult;

export interface ContextBridgeDeps {
  execFile?: ExecFileFn;
  env?: NodeJS.ProcessEnv;
  fileExists?: (candidate: string) => boolean;
  platform?: NodeJS.Platform;
}

export type ContextBridgeResult =
  | {
      ok: true;
      response: DshContextResponse;
    }
  | {
      ok: false;
      code:
        | "cli-missing"
        | "spawn-failed"
        | "timeout"
        | "aborted"
        | "invalid-json"
        | "schema-mismatch";
      diagnostic: string;
    };

const IDENTITY_OVERRIDE_ENV = [
  "DSH_PHRONIA_CONTEXT_ID",
  "DSH_SHELL",
  "PHRONIA_CONTEXT_ID",
  "TRELLIS_CONTEXT_ID",
] as const;

const SECRET_ENV_PATTERNS = [
  /TOKEN/i,
  /SECRET/i,
  /PASSWORD/i,
  /PASSWD/i,
  /API_KEY/i,
  /PRIVATE_KEY/i,
  /^AWS_/i,
  /^GITHUB_/i,
  /^GITLAB_/i,
  /^NPM_/i,
] as const;

export function findProjectRoot(
  start: string,
  markers: readonly string[],
): string | null {
  let directory = path.resolve(start);
  for (;;) {
    if (markers.some((marker) => fs.existsSync(path.join(directory, marker)))) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

export function resolveCli(
  projectRoot: string,
  options: {
    cliPath?: string | null;
    env?: NodeJS.ProcessEnv;
    fileExists?: (candidate: string) => boolean;
    platform?: NodeJS.Platform;
  } = {},
): string | null {
  const env = options.env ?? process.env;
  const fileExists = options.fileExists ?? fs.existsSync;
  const explicit = nonEmpty(options.cliPath) ?? nonEmpty(env.PHRONIA_CLI_PATH);
  if (explicit) return explicit;

  const binName = options.platform === "win32" ? "phronia.cmd" : "phronia";
  const projectBin = path.join(projectRoot, "node_modules", ".bin", binName);
  if (fileExists(projectBin)) return projectBin;

  return "phronia";
}

export function scrubEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const scrubbed: Record<string, string> = {};
  const overrides = new Set<string>(IDENTITY_OVERRIDE_ENV);
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    if (overrides.has(key)) continue;
    if (SECRET_ENV_PATTERNS.some((pattern) => pattern.test(key))) continue;
    scrubbed[key] = value;
  }
  return scrubbed;
}

export function buildContextRequest(
  options: ContextBridgeOptions,
): DshContextRequest {
  const allowSingleSessionFallback =
    options.allowSingleSessionFallback ?? false;
  const native: Record<string, unknown> = {
    event: options.event,
  };
  if (typeof options.step === "number") native.step = options.step;
  if (options.toolName) native.tool_name = options.toolName;
  return {
    schemaVersion: 1,
    event: options.event,
    platform: {
      id: "dsh",
      ...(options.harnessVersion
        ? { harnessVersion: options.harnessVersion }
        : {}),
      ...(options.adapterId ? { adapterId: options.adapterId } : {}),
    },
    projectRoot: options.projectRoot,
    input: {
      session_id: options.sessionId,
      ...(options.parentSessionId
        ? { parent_session_id: options.parentSessionId }
        : {}),
      cwd: options.cwd,
      ...(options.prompt ? { prompt: options.prompt } : {}),
      ...(options.agentType ? { agent_type: options.agentType } : {}),
      ...(options.taskRef ? { task_ref: options.taskRef } : {}),
      // The CLI builds `ContextRequest` from flags + the raw payload; hints
      // are not transported separately, so every hint the core reads is also
      // present in the payload with its native field name.
      allow_single_session_fallback: allowSingleSessionFallback,
      native,
    },
    hints: {
      sessionId: options.sessionId,
      ...(options.parentSessionId
        ? { parentSessionId: options.parentSessionId }
        : {}),
      cwd: options.cwd,
      ...(options.prompt ? { prompt: options.prompt } : {}),
      ...(options.agentType ? { agentType: options.agentType } : {}),
      ...(options.taskRef ? { taskRef: options.taskRef } : {}),
      ...(options.toolName ? { toolName: options.toolName } : {}),
      allowSingleSessionFallback,
    },
  };
}

export async function runContextBridge(
  options: ContextBridgeOptions,
  deps: ContextBridgeDeps = {},
): Promise<ContextBridgeResult> {
  const env = deps.env ?? process.env;
  const cli = resolveCli(options.projectRoot, {
    cliPath: options.cliPath,
    env,
    ...(deps.fileExists ? { fileExists: deps.fileExists } : {}),
    ...(deps.platform ? { platform: deps.platform } : {}),
  });
  if (!cli) {
    return {
      ok: false,
      code: "cli-missing",
      diagnostic:
        "phronia CLI not found (set PHRONIA_CLI_PATH or install phronia in the project)",
    };
  }

  const request = buildContextRequest(options);
  const args = [
    "context",
    "--event",
    request.event,
    "--platform",
    "dsh",
    ...(request.platform.adapterId
      ? ["--adapter", request.platform.adapterId]
      : []),
    "--project-root",
    request.projectRoot,
    "--input",
    "-",
    "--json",
  ];

  let result: ExecFileResult;
  try {
    result = await (deps.execFile ?? defaultExecFile)({
      file: cli,
      args,
      cwd: request.projectRoot,
      input: JSON.stringify(request.input),
      env: scrubEnv(env),
      timeoutMs: options.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      code: "spawn-failed",
      diagnostic: `phronia context could not run: ${errorMessage(error)}`,
    };
  }

  if (result.error) {
    if (/ENOENT/i.test(result.error)) {
      return {
        ok: false,
        code: "cli-missing",
        diagnostic:
          "phronia CLI not found (set PHRONIA_CLI_PATH or install phronia in the project)",
      };
    }
    const code = /timed?\s*out|ETIMEDOUT/i.test(result.error)
      ? "timeout"
      : "spawn-failed";
    return {
      ok: false,
      code,
      diagnostic:
        code === "timeout"
          ? `phronia context timed out after ${options.timeoutMs}ms`
          : `phronia context failed: ${result.error}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (error) {
    return {
      ok: false,
      code: "invalid-json",
      diagnostic: `phronia context returned invalid JSON: ${errorMessage(error)}`,
    };
  }

  if (!isRecord(parsed) || parsed.schemaVersion !== 1) {
    return {
      ok: false,
      code: "schema-mismatch",
      diagnostic:
        "phronia context returned an unsupported schemaVersion (expected 1)",
    };
  }
  if (!Array.isArray(parsed.blocks)) {
    return {
      ok: false,
      code: "schema-mismatch",
      diagnostic: "phronia context response is missing a blocks array",
    };
  }

  return {
    ok: true,
    response: parsed as unknown as Extract<ContextBridgeResult, { ok: true }>["response"],
  };
}

/** Default `execFile` wrapper. Exported so tests can assert the argv shape. */
export const defaultExecFile: ExecFileFn = (invocation) =>
  new Promise((resolve) => {
    const child = execFile(
      invocation.file,
      [...invocation.args],
      {
        cwd: invocation.cwd,
        env: invocation.env,
        timeout: invocation.timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        encoding: "utf8",
        ...(invocation.signal ? { signal: invocation.signal } : {}),
      },
      (error, stdout, stderr) => {
        const timedOut =
          error !== null &&
          (error as { killed?: boolean }).killed === true;
        resolve({
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          ...(error
            ? {
                error: timedOut
                  ? `phronia context timed out after ${invocation.timeoutMs}ms`
                  : error.message,
              }
            : {}),
        });
      },
    );
    if (!child.stdin) return;
    child.stdin.on("error", () => {
      // The process may exit before reading stdin; the callback still reports
      // the real status. Never let an EPIPE crash the host.
    });
    child.stdin.end(invocation.input);
  });

function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
