/**
 * Child context planning for sub-agent dispatch.
 *
 * dsh forbids rewriting tool arguments, and `tools/pre-execute` is
 * admission-only (`allow` / `deny` / `cancel` / `ask`). The dispatch path
 * therefore:
 *
 * 1. calls the project's `phronia context --event subagent-spawn` plan,
 * 2. returns `deny` / `ask` for a policy refusal, or `allow` otherwise,
 * 3. caches the evaluated plan so the child's own `agent/pre-step` can push
 *    the context without a second bridge call.
 *
 * The child's first `agent/pre-step` is the primary context path.
 * `resolveChildContext()` decides and returns the rendered context; the
 * pre-step adapter delivers it through the host `PreStepDecision.messages`
 * array and never mutates the event payload. A `set-prompt` /
 * `prepend-prompt` mutation is injected as context (never claimed as prompt
 * rewriting). The role-skill pull prelude remains the no-plugin fallback.
 */

import type {
  ContextBridgeOptions,
  ContextBridgeResult,
} from "./context-bridge.js";
import { findProjectRoot, runContextBridge } from "./context-bridge.js";
import type { ResolvedDshPluginConfig } from "./config.js";
import { DSH_SUBAGENT_TOOL_NAMES } from "./compat.js";
import { diagnoseOnce, type DiagnosticSink } from "./diagnostics.js";
import type { DshHandshakeMeta } from "./handshake.js";
import { writeHandshakeFromMeta } from "./handshake.js";
import { DispatchInjections } from "./injection.js";
import { cwdOf, liveCwdOf } from "./session-gate.js";
import {
  hasMarker,
  hasPhroniaMarker,
  latestUserText,
  renderContextResponse,
  type DshContextMutation,
  type DshContextResponse,
  type RenderedContext,
} from "./messages.js";
import {
  argsFromPayload,
  asRecord,
  cwdFromPayload,
  isSubagentPayload,
  numberValue,
  parentSessionIdFromPayload,
  sessionIdFromPayload,
  signalFromPayload,
  stringValue,
  toolNameFromPayload,
} from "./payload.js";
import type { DshEventHandler } from "./tools.js";

export type DshRole = "implement" | "check" | "research";

/**
 * Official dsh `PreToolDecision` shape. `tools/pre-execute` is admission only;
 * it has no `accept`/`additionalContexts`/`content` fields. Context is pushed
 * by the child's `agent/pre-step` instead.
 */
export type DshPreToolDecision =
  | { kind: "allow" }
  | { kind: "deny"; reason: string }
  | { kind: "cancel" }
  | { kind: "ask"; reason?: string; displayReason?: string };

export type DshPreToolHandler = (
  payload: unknown,
  next?: () => unknown,
) => unknown;

export interface SubagentDispatchDeps {
  runContext?: (
    options: ContextBridgeOptions,
    deps?: { env?: NodeJS.ProcessEnv },
  ) => Promise<ContextBridgeResult>;
  env?: NodeJS.ProcessEnv;
  registry?: DispatchInjections;
  /** Session-gate observer; when present it is the single root authority. */
  observeProjectRoot?: (sessionId: string, cwd: string) => string | null;
  writeEvidence?: (projectRoot: string, meta: DshHandshakeMeta) => void;
  /** Resolve the live working directory on hosts with workingDirectory. */
  resolveCwd?: (value: unknown) => string | null;
}

const DSH_ROLE_RE =
  /\b(?:phronia|trellis)-agent-(implement|check|research)\b/i;
const DSH_SHORT_ROLE_RE = /\b(?:phronia|trellis)-(implement|check|research)\b/i;
const EXACT_ROLE_RE =
  /^(?:(?:phronia|trellis)-)?(?:agent-)?(implement|check|research)$/i;
const ACTIVE_TASK_LINE = /^\s*Active task:\s*(.+?)\s*$/i;
const AUTH_TOOL_FIELDS = [
  "subagent_type",
  "subagentType",
  "subagent_type_name",
  "subagentTypeName",
  "subagent_name",
  "subagentName",
  "agent_type",
  "agentType",
  "agent_name",
  "agentName",
  "agent",
  "role",
  "name",
] as const;

/** Normalize a skill/agent name or a bare role to the dispatch role. */
export function normalizeDshRole(value: string | null | undefined): DshRole | null {
  if (typeof value !== "string") return null;
  const match = EXACT_ROLE_RE.exec(value.trim());
  if (!match) return null;
  return match[1].toLowerCase() as DshRole;
}

/** Find a role token anywhere in a dispatch prompt. */
export function roleFromText(text: string | null | undefined): DshRole | null {
  if (typeof text !== "string" || text.trim().length === 0) return null;
  const explicit = DSH_ROLE_RE.exec(text) ?? DSH_SHORT_ROLE_RE.exec(text);
  if (explicit) return explicit[1].toLowerCase() as DshRole;
  const exact = normalizeDshRole(text);
  return exact;
}

export function roleFromArgs(
  args: Record<string, unknown> | null,
): DshRole | null {
  if (!args) return null;
  for (const key of AUTH_TOOL_FIELDS) {
    const role = normalizeDshRole(stringValue(args[key]));
    if (role) return role;
  }
  const prompt = stringValue(args.prompt) ?? stringValue(args.message);
  return roleFromText(prompt);
}

/** Parse `Active task: <path>` from the first non-empty prompt line. */
export function parseActiveTask(
  prompt: string | null | undefined,
): string | null {
  if (typeof prompt !== "string" || prompt.trim().length === 0) return null;
  for (const line of prompt.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const match = ACTIVE_TASK_LINE.exec(line);
    if (match === null) return null;
    const value = match[1]?.trim() ?? "";
    return value.length > 0 ? value : null;
  }
  return null;
}

/**
 * DSH 0.4 wraps the initial task delivered to a child in an attributed relay
 * message. Remove only that synthetic prefix before deriving role/task facts.
 */
export function stripSubagentRelayPrefix(
  prompt: string | null,
): string | null {
  if (prompt === null) return null;
  let text = prompt;
  for (let count = 0; count < 4; count += 1) {
    const next = text.replace(
      /^Agent [^\r\n]+ sent a message:\s*(?:\r?\n|$)/,
      "",
    );
    if (next === text) break;
    text = next;
  }
  return text;
}

export function taskRefFromArgs(
  args: Record<string, unknown> | null,
): string | null {
  if (!args) return null;
  for (const key of ["task_ref", "taskRef", "active_task", "activeTask"]) {
    const value = stringValue(args[key]);
    if (value) return value;
  }
  return null;
}

/** The rendered, model-visible deny reason. */
export function denyReason(mutation: DshContextMutation): string {
  if (mutation.op !== "deny") return "";
  const code = mutation.code ? ` [${mutation.code}]` : "";
  const steps = (mutation.next ?? []).filter(
    (step) => typeof step === "string" && step.trim().length > 0,
  );
  const body = `Phronia dispatch denied${code}: ${mutation.reason}`;
  return steps.length > 0 ? `${body}\nNext steps:\n- ${steps.join("\n- ")}` : body;
}

export function findDeny(
  response: DshContextResponse,
): DshContextMutation | null {
  return (
    (response.mutations ?? []).find((mutation) => mutation.op === "deny") ?? null
  );
}

export function createDispatchHandler(
  sink: DiagnosticSink,
  config: ResolvedDshPluginConfig,
  handshake: DshHandshakeMeta,
  deps: SubagentDispatchDeps = {},
): DshPreToolHandler {
  const runBridge = deps.runContext ?? runContextBridge;
  const env = deps.env ?? process.env;
  const registry = deps.registry ?? new DispatchInjections();
  const writeEvidence =
    deps.writeEvidence ??
    ((root: string, meta: DshHandshakeMeta) => {
      writeHandshakeFromMeta(root, meta);
    });
  const seen = new Set<string>();

  return async function preExecute(
    rawPayload: unknown,
    next?: () => unknown,
  ): Promise<unknown> {
    const payload = asRecord(rawPayload);
    if (!payload) return next?.();

    const toolName = toolNameFromPayload(payload);
    const allowed = config.subagentToolNames.some(
      (name) => name.toLowerCase() === toolName,
    );
    if (toolName !== null && !allowed) return next?.();

    const args = argsFromPayload(payload);
    const prompt =
      stringValue(args?.prompt) ??
      stringValue(args?.message) ??
      stringValue(payload.prompt) ??
      latestUserText(payload.messages);
    const role = roleFromArgs(args) ?? roleFromText(prompt);
    if (!role) return next?.();
    // A role in the prompt with a non-subagent tool name is not a dispatch
    // this plugin owns; only proceed when the name is absent or matches.
    if (toolName === null && args === null) return next?.();

    const sessionId = sessionIdFromPayload(payload);
    if (!sessionId) {
      diagnoseOnce(
        seen,
        sink,
        "no-session",
        "subagent dispatch payload has no session id; admission skipped",
      );
      return next?.();
    }
    const cwd = (deps.resolveCwd ?? ((value: unknown) => liveCwdOf(sink, value)))(payload);
    if (cwd === null) return next?.();
    const projectRoot = findProjectRoot(cwd, config.projectMarkers);
    if (!projectRoot) return next?.();

    const taskRef = taskRefFromArgs(args) ?? parseActiveTask(prompt);
    const signal = signalFromPayload(payload);
    const result = await runBridge(
      {
        event: "subagent-spawn",
        projectRoot,
        sessionId,
        parentSessionId: sessionId,
        cwd,
        prompt,
        agentType: role,
        taskRef,
        toolName: toolName ?? DSH_SUBAGENT_TOOL_NAMES[0],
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
          sink,
          result.code,
          `${result.diagnostic} (subagent dispatch)`,
        );
      }
      return next?.();
    }

    try {
      writeEvidence(projectRoot, handshake);
    } catch {
      // Evidence is best-effort; never block a dispatch on it.
    }

    const deny = findDeny(result.response);
    if (deny) {
      const reason = denyReason(deny);
      return config.dispatchAdmission === "ask"
        ? { kind: "ask", reason }
        : { kind: "deny", reason };
    }

    // Pre-tool cannot attach context. Cache the evaluated plan so the child's
    // own `agent/pre-step` can inject it without a second bridge call.
    registry.record(role, taskRef, result.response);
    return { kind: "allow" };
  };
}

export interface ChildContextDeps {
  runContext?: (
    options: ContextBridgeOptions,
    deps?: { env?: NodeJS.ProcessEnv },
  ) => Promise<ContextBridgeResult>;
  env?: NodeJS.ProcessEnv;
  registry?: DispatchInjections;
  /** Session-gate observer; when present it is the single root authority. */
  observeProjectRoot?: (sessionId: string, cwd: string) => string | null;
  writeEvidence?: (projectRoot: string, meta: DshHandshakeMeta) => void;
  seen?: Set<string>;
  /** Per-child-session dedupe for hosts that rebuild the message list. */
  injected?: Set<string>;
  /** Resolve the live working directory on hosts with workingDirectory. */
  resolveCwd?: (value: unknown) => string | null;
}

/**
 * Resolve the rendered child-side context for the subagent's first
 * `agent/pre-step`.
 *
 * This is the primary delivery plan, not a fallback: `tools/pre-execute` is
 * admission-only in dsh. When the dispatch hook already evaluated the plan,
 * the cached response is reused; otherwise the plan is evaluated here. The
 * role-skill pull prelude remains the no-plugin fallback.
 *
 * Returns `null` when nothing should be injected. The caller delivers the
 * returned rendering through the pre-step decision; this function treats the
 * event payload as read-only.
 */
export async function resolveChildContext(
  payload: unknown,
  sink: DiagnosticSink,
  config: ResolvedDshPluginConfig,
  handshake: DshHandshakeMeta,
  deps: ChildContextDeps = {},
): Promise<RenderedContext | null> {
  const record = asRecord(payload);
  if (!record || !isSubagentPayload(record)) return null;

  const sessionId = sessionIdFromPayload(record);
  if (!sessionId) return null;
  const step = numberValue(record.step);
  if (step !== null && step > 1) return null;

  const prompt = stripSubagentRelayPrefix(
    latestUserText(record.messages) ?? stringValue(record.prompt) ?? null,
  );
  const role = roleFromText(prompt) ?? roleFromArgs(argsFromPayload(record));
  if (!role) return null;
  const taskRef = parseActiveTask(prompt);
  const registry = deps.registry ?? new DispatchInjections();
  const injected = deps.injected ?? new Set<string>();
  const injectionKey = `${sessionId}\u0000${role}\u0000${taskRef ?? ""}`;
  const seen = deps.seen ?? new Set<string>();

  if (injected.has(injectionKey) || hasPhroniaMarker(record.messages)) {
    return null;
  }

  let recordPlan = registry.get(role, taskRef);
  if (recordPlan && hasMarker(record.messages, recordPlan.marker)) {
    injected.add(injectionKey);
    return null;
  }

  if (!recordPlan) {
    const sessionCwd = (deps.resolveCwd ?? cwdOf)(record);
    const cwd = sessionCwd ?? cwdFromPayload(record);
    const projectRoot =
      deps.observeProjectRoot === undefined
        ? findProjectRoot(cwd, config.projectMarkers)
        : sessionCwd === null
          ? null
          : deps.observeProjectRoot(sessionId, sessionCwd);
    if (!projectRoot) return null;

    const runBridge = deps.runContext ?? runContextBridge;
    const env = deps.env ?? process.env;
    const parentSessionId = parentSessionIdFromPayload(record);
    const signal = signalFromPayload(record);
    const result = await runBridge(
      {
        event: "subagent-spawn",
        projectRoot,
        sessionId,
        ...(parentSessionId ? { parentSessionId } : {}),
        cwd,
        prompt,
        agentType: role,
        taskRef,
        toolName: DSH_SUBAGENT_TOOL_NAMES[0],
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
          sink,
          result.code,
          `${result.diagnostic} (child context)`,
        );
      }
      return null;
    }

    try {
      (deps.writeEvidence ?? writeHandshakeFromMeta)(projectRoot, handshake);
    } catch {
      // Evidence is best-effort.
    }

    const deny = findDeny(result.response);
    if (deny) {
      // A child already exists; a deny cannot unspawn it. The dispatch path is
      // the admission gate. Do not inject policy text the child cannot act on.
      diagnoseOnce(
        seen,
        sink,
        "child-deny",
        "child context received a deny after the child was created; admission belongs on the dispatch hook",
      );
      return null;
    }

    recordPlan = registry.record(role, taskRef, result.response);
  }

  const rendered = renderContextResponse(recordPlan.response, config.maxBytes);
  if (rendered.rendered.length === 0) return null;
  if (hasMarker(record.messages, rendered.marker)) {
    injected.add(injectionKey);
    return null;
  }

  const downgraded = (recordPlan.response.mutations ?? []).some(
    (mutation) =>
      mutation.op === "set-prompt" || mutation.op === "prepend-prompt",
  );
  if (downgraded) {
    diagnoseOnce(
      seen,
      sink,
      "prompt-mutation",
      "dsh cannot rewrite sub-agent arguments; the prompt mutation is injected as context at the child's first step",
    );
  }

  injected.add(injectionKey);
  return rendered;
}

export type { DshEventHandler };
