/**
 * `phronia_dispatch` — Phronia-owned child handle.
 *
 * Host API proof (dsh 0.2.2-rc.5):
 * - `ctx.subagents.startActivation(spec)` is public and returns
 *   `SubagentActivation { childId, name, messageId?, result, dispose() }`.
 * - The native `subagent` tool returns only `{ kind, name }`; it does not
 *   expose a child id, so this tool must not depend on its result.
 * - `subagent/end` carries the official `SubagentRunEndInfo` with `id` (the
 *   child session id), `parentSessionId`, and `stopReason`.
 *
 * The tool therefore starts the child through the public activation API,
 * records the returned `childId`/`name` in the settlement ledger immediately,
 * and returns `{ childId, name, state: "started" }`. A host without that API
 * fails closed with a model-visible reason; the guarded native `subagent` path
 * (tools/pre-execute admission + child first-step context) remains available.
 *
 * Context policy is not duplicated here: the tool calls the project's
 * `phronia context --event subagent-spawn` plan before spawning, returns a
 * model-visible denial and starts no child when the plan says deny, and caches
 * the allowed plan for the child's own first `agent/pre-step`.
 */

import type {
  ContextBridgeOptions,
  ContextBridgeResult,
} from "./context-bridge.js";
import { findProjectRoot, runContextBridge } from "./context-bridge.js";
import { cwdOf } from "./session-gate.js";
import type { ResolvedDshPluginConfig } from "./config.js";
import { diagnoseOnce, type DiagnosticSink } from "./diagnostics.js";
import type { DshHandshakeMeta } from "./handshake.js";
import { writeHandshakeFromMeta } from "./handshake.js";
import { DispatchInjections } from "./injection.js";
import type { SettlementLedger } from "./ledger.js";
import {
  parseActiveTask,
  denyReason,
  findDeny,
  normalizeDshRole,
  taskRefFromArgs,
  type DshRole,
} from "./subagent.js";
import { asRecord, isAbortSignal } from "./payload.js";
import type {
  DshEventHandler,
  DshToolDefinition,
} from "./tools.js";

/** Minimal structural `ctx.subagents` surface used by dispatch. */
export interface DshSubagentsService {
  startActivation?: (
    spec: DshActivationSpec,
  ) => Promise<DshActivation>;
  getProvider?: (name: string) => unknown;
}

export interface DshActivationSpec {
  provider: string;
  label: string;
  name?: string;
  prompt: readonly DshContentBlock[];
  parent: unknown;
  signal: AbortSignal;
  delivery: "parent" | "caller";
  maxDepth?: number;
}

export interface DshContentBlock {
  type: "text";
  text: string;
}

export interface DshActivation {
  childId?: unknown;
  name?: unknown;
  result?: unknown;
  dispose?: unknown;
}

export interface DshDispatchHost extends DiagnosticSink {
  subagents?: DshSubagentsService;
}

export interface DshToolExec {
  agent?: unknown;
  signal?: unknown;
  sessionId?: string;
}

export type DispatchState =
  | "started"
  | "denied"
  | "unavailable"
  | "failed";

export interface DispatchToolResult {
  childId?: string;
  name?: string;
  state: DispatchState;
  code?: string;
  reason?: string;
  role?: DshRole;
}

export interface DispatchRuntime {
  definition: DshToolDefinition;
}

export interface DispatchDeps {
  runContext?: (
    options: ContextBridgeOptions,
    deps?: { env?: NodeJS.ProcessEnv },
  ) => Promise<ContextBridgeResult>;
  env?: NodeJS.ProcessEnv;
  registry?: DispatchInjections;
  ledger?: SettlementLedger;
  provider?: string;
  /** Session-gate observer; when present it is the single root authority. */
  observeProjectRoot?: (sessionId: string, cwd: string) => string | null;
  writeEvidence?: (projectRoot: string, meta: DshHandshakeMeta) => void;
  /** Resolve the live working directory on hosts with workingDirectory. */
  resolveCwd?: (execution: unknown) => string | null;
}

const DISPATCH_TOOL_NAME = "phronia_dispatch";
const ROLE_SKILL = (role: DshRole): string => `phronia-agent-${role}`;
const DISPATCH_INPUT_SCHEMA = {
  type: "object",
  properties: {
    role: {
      type: "string",
      enum: ["implement", "check", "research"],
      description:
        "Phronia role to dispatch; the child loads exactly phronia-agent-<role>.",
    },
    task_ref: {
      type: "string",
      description:
        "Active task path; optional when the prompt starts with `Active task:`.",
    },
    prompt: {
      type: "string",
      description: "The task instruction for the child.",
    },
    name: {
      type: "string",
      description:
        "Optional child name; defaults to phronia-agent-<role>.",
    },
    background: {
      type: "boolean",
      description:
        "Accepted for workflow compatibility; the child always runs concurrently and is awaited with phronia_wait.",
    },
  },
  required: ["role", "prompt"],
  additionalProperties: false,
} as const;
const DISPATCH_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    childId: { type: "string" },
    name: { type: "string" },
    state: {
      type: "string",
      enum: ["started", "denied", "unavailable", "failed"],
    },
    code: { type: "string" },
    reason: { type: "string" },
    role: { type: "string" },
  },
  required: ["state"],
  additionalProperties: false,
} as const;

export function createDispatchTool(
  host: DshDispatchHost,
  config: ResolvedDshPluginConfig,
  handshake: DshHandshakeMeta,
  deps: DispatchDeps = {},
): DispatchRuntime {
  const runBridge = deps.runContext ?? runContextBridge;
  const env = deps.env ?? process.env;
  const registry = deps.registry ?? new DispatchInjections();
  const ledger = deps.ledger;
  const provider = deps.provider ?? config.dispatchProvider;
  const writeEvidence =
    deps.writeEvidence ??
    ((root: string, meta: DshHandshakeMeta) => {
      writeHandshakeFromMeta(root, meta);
    });
  const seen = new Set<string>();

  const definition: DshToolDefinition = {
    name: DISPATCH_TOOL_NAME,
    description:
      "Start a Phronia role child through the host subagent API and return its stable child session id. Runs the project dispatch policy first: a policy denial starts no child. Use phronia_wait with the returned childId when dependent work is done. Never guess or reuse a display name.",
    parameters: DISPATCH_INPUT_SCHEMA,
    output: {
      schema: DISPATCH_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [
        { type: "text", text: JSON.stringify(value) },
      ],
    },
    isConcurrencySafe: () => false,
    execute: async (rawArgs: unknown, rawExec?: unknown) => {
      const args = asRecord(rawArgs);
      const prompt = stringArg(args?.prompt);
      if (!prompt) {
        return {
          state: "denied",
          code: "DISPATCH_PROMPT_REQUIRED",
          reason: "phronia_dispatch requires a non-empty prompt",
        } satisfies DispatchToolResult;
      }
      const role = normalizeDshRole(stringArg(args?.role));
      if (!role) {
        return {
          state: "denied",
          code: "DISPATCH_ROLE_INVALID",
          reason:
            "role must be implement, check, or research (or a phronia-agent-<role> name)",
        } satisfies DispatchToolResult;
      }

      const exec = asRecord(rawExec);
      const agent = asRecord(exec?.agent);
      const session = asRecord(agent?.session);
      const header = asRecord(session?.header);
      const parentSessionId =
        stringArg(header?.id) ??
        stringArg(agent?.id) ??
        stringArg(session?.id) ??
        stringArg(exec?.sessionId);
      if (!parentSessionId) {
        return {
          state: "unavailable",
          role,
          reason:
            "phronia_dispatch requires the calling agent's session id; use the native subagent tool",
        } satisfies DispatchToolResult;
      }
      const cwd = (deps.resolveCwd ?? cwdOf)(rawExec);
      if (cwd === null) {
        return {
          state: "unavailable",
          role,
          reason:
            "the calling session has no working directory; phronia_dispatch cannot resolve a project root",
        } satisfies DispatchToolResult;
      }
      const projectRoot =
        deps.observeProjectRoot === undefined
          ? findProjectRoot(cwd, config.projectMarkers)
          : deps.observeProjectRoot(parentSessionId, cwd);
      if (!projectRoot) {
        return {
          state: "unavailable",
          role,
          reason: "no .phronia project root was found from the calling session",
        } satisfies DispatchToolResult;
      }

      const requestedTask = taskRefFromArgs(args) ?? parseActiveTask(prompt);
      const signal = abortSignal(exec?.signal);
      const result = await runBridge(
        {
          event: "subagent-spawn",
          projectRoot,
          sessionId: parentSessionId,
          parentSessionId,
          cwd,
          prompt,
          agentType: role,
          taskRef: requestedTask,
          toolName: DISPATCH_TOOL_NAME,
          allowSingleSessionFallback: false,
          harnessVersion: handshake.harnessVersion,
          adapterId: handshake.adapterId,
          cliPath: config.cliPath,
          timeoutMs: config.timeoutMs,
          ...(signal ? { signal } : {}),
        },
        { env },
      );

      if (!result.ok) {
        if (result.code !== "aborted") {
          diagnoseOnce(
            seen,
            host,
            result.code,
            `${result.diagnostic} (phronia_dispatch)`,
          );
        }
        return {
          state: "unavailable",
          role,
          code: result.code,
          reason: result.diagnostic,
        } satisfies DispatchToolResult;
      }

      try {
        writeEvidence(projectRoot, handshake);
      } catch {
        // Evidence is best-effort; never block a dispatch on it.
      }

      const deny = findDeny(result.response);
      if (deny?.op === "deny") {
        const reason = denyReason(deny);
        return {
          state: "denied",
          role,
          ...(deny.code ? { code: deny.code } : {}),
          reason:
            config.dispatchAdmission === "ask"
              ? `${reason}\nApproval is required; no child was started.`
              : reason,
        } satisfies DispatchToolResult;
      }

      const taskRef =
        requestedTask ?? stringArg(result.response.session?.task);
      // Cache the allowed plan keyed by role + task so the child's own
      // `agent/pre-step` pushes the context without a second bridge call.
      registry.record(role, taskRef, result.response);

      const service = host.subagents;
      if (!service || typeof service.startActivation !== "function") {
        return {
          state: "unavailable",
          role,
          code: "DISPATCH_API_UNAVAILABLE",
          reason:
            "this host exposes no public subagent activation API; use the native subagent tool (its tools/pre-execute admission and child first-step context still apply)",
        } satisfies DispatchToolResult;
      }
      if (
        typeof service.getProvider === "function" &&
        service.getProvider(provider) === undefined
      ) {
        return {
          state: "unavailable",
          role,
          code: "DISPATCH_PROVIDER_UNAVAILABLE",
          reason: `no subagent provider "${provider}" is registered; use the native subagent tool`,
        } satisfies DispatchToolResult;
      }
      if (!agent) {
        return {
          state: "unavailable",
          role,
          reason:
            "phronia_dispatch requires the exact calling agent; use the native subagent tool",
        } satisfies DispatchToolResult;
      }

      const childPrompt = buildChildPrompt(role, taskRef, prompt);
      const requestedName =
        stringArg(args?.name) ?? ROLE_SKILL(role);
      const activationSignal = signal ?? new AbortController().signal;
      // Match the native tool's recursion guard: one delegation level. A
      // deeper child is rejected instead of silently inheriting no cap.
      const parentDepth =
        typeof header?.delegationDepth === "number" &&
        Number.isSafeInteger(header.delegationDepth) &&
        header.delegationDepth >= 0
          ? header.delegationDepth
          : 0;
      const maxDepth = parentDepth + 1;
      let activation: DshActivation;
      try {
        activation = await service.startActivation({
          provider,
          label: `phronia-${role}`,
          name: requestedName,
          prompt: [{ type: "text", text: childPrompt }],
          parent: exec?.agent,
          signal: activationSignal,
          delivery: "parent",
          maxDepth,
        });
      } catch (error) {
        const message = errorMessage(error);
        if (
          requestedName === ROLE_SKILL(role) &&
          /name|duplicate|already|invalid|taken/i.test(message)
        ) {
          // A repeated role dispatch can collide on the default name. Let the
          // host allocate `agent-N`; the returned name is the real handle.
          try {
            activation = await service.startActivation({
              provider,
              label: `phronia-${role}`,
              prompt: [{ type: "text", text: childPrompt }],
              parent: exec?.agent,
              signal: activationSignal,
              delivery: "parent",
              maxDepth,
            });
          } catch (retryError) {
            diagnoseOnce(
              seen,
              host,
              "activation-failed",
              `subagent activation failed: ${errorMessage(retryError)}`,
            );
            return {
              state: "failed",
              role,
              code: "DISPATCH_START_FAILED",
              reason: `subagent activation failed: ${errorMessage(retryError)}`,
            } satisfies DispatchToolResult;
          }
        } else {
          diagnoseOnce(
            seen,
            host,
            "activation-failed",
            `subagent activation failed: ${message}`,
          );
          return {
            state: "failed",
            role,
            code: "DISPATCH_START_FAILED",
            reason: `subagent activation failed: ${message}`,
          } satisfies DispatchToolResult;
        }
      }

      const childId = stringArg(activation.childId);
      const childName = stringArg(activation.name) ?? requestedName;
      if (!childId) {
        // Never return a guessed handle. Release the untracked activation and
        // tell the model; a wait cannot resolve a child without a stable id.
        try {
          const dispose = activation.dispose;
          if (typeof dispose === "function") await dispose();
        } catch {
          // Disposal is best-effort; the fail-closed result is the contract.
        }
        return {
          state: "failed",
          role,
          name: childName,
          code: "DISPATCH_CHILD_ID_MISSING",
          reason:
            "the host activation returned no child id; do not call phronia_wait for this child",
        } satisfies DispatchToolResult;
      }

      ledger?.recordDispatch({
        childId,
        parentSessionId,
        name: childName,
      });
      return {
        childId,
        name: childName,
        state: "started",
        role,
      } satisfies DispatchToolResult;
    },
  };

  return { definition };
}

/** Build the child instruction: Active task first, exact role skill, user prompt. */
export function buildChildPrompt(
  role: DshRole,
  taskRef: string | null,
  prompt: string,
): string {
  const roleSkill = ROLE_SKILL(role);
  const body = stripLeadingActiveTask(prompt);
  const lines: string[] = [];
  if (taskRef) lines.push(`Active task: ${taskRef}`);
  lines.push(
    `You are already the ${roleSkill} sub-agent. Load exactly one role skill: ${roleSkill}. Do not spawn another sub-agent.`,
  );
  if (body.trim().length > 0) {
    lines.push("");
    lines.push(body.trim());
  }
  return lines.join("\n");
}

function stripLeadingActiveTask(prompt: string): string {
  const lines = prompt.split(/\r?\n/);
  let index = 0;
  while (index < lines.length && lines[index].trim() === "") index += 1;
  if (index < lines.length && /^\s*Active task:\s*/i.test(lines[index])) {
    return lines.slice(index + 1).join("\n");
  }
  return prompt;
}

function stringArg(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function abortSignal(value: unknown): AbortSignal | undefined {
  return isAbortSignal(value) ? value : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type { DshEventHandler };
