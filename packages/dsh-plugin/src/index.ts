/**
 * `@phronia/dsh` — profile-scoped Cordis plugin for DeepSeek Harness.
 *
 * Phase 1 responsibilities:
 * - `agent/pre-step` session-start/user-prompt injection with digest dedupe
 * - `shellEnv.register` for `DSH_PHRONIA_CONTEXT_ID`
 * - runtime evidence handshake for `doctor`
 *
 * Sub-agent admission, `phronia_wait`, host commands, and child-side
 * injection are Phase 2 and are deliberately absent.
 */

import {
  adapterIdForHarnessVersion,
  detectHarnessVersion,
  DSH_EVENT_AGENT_PRE_STEP,
  DSH_EVENT_SHELL_ENV,
  PLUGIN_ID,
} from "./compat.js";
import {
  resolveConfig,
  type DshPluginConfig,
  type ResolvedDshPluginConfig,
} from "./config.js";
import {
  findProjectRoot,
  runContextBridge,
  type ContextBridgeResult,
} from "./context-bridge.js";
import {
  applyPhroniaMessage,
  latestUserText,
  promptHasSkipKeyword,
  renderContextResponse,
  type DshInbox,
  type DshStepPayload,
} from "./messages.js";
import {
  registerSessionEnv,
  type DisposableLike,
  type DshShellEnvHost,
} from "./session-env.js";
import {
  writePluginHandshake,
  type DshHandshakeCapabilities,
} from "./handshake.js";

export interface DshPluginLogger {
  warn?: (message: string) => void;
  info?: (message: string) => void;
  debug?: (message: string) => void;
}

export interface DshSessionProjectionService {
  /** Whether a prior projection/message is still visible to the model. */
  has?: (sessionId: string, marker: string) => boolean;
  /** Projection content, searched for the marker when `has` is absent. */
  get?: (sessionId: string) => unknown;
}

export type DshPreStepHandler = (
  payload: unknown,
  next?: () => unknown,
) => unknown;

export interface DshPluginContext {
  on?: (event: string, handler: DshPreStepHandler) => DisposableLike;
  shellEnv?: DshShellEnvHost;
  sessionProjections?: DshSessionProjectionService;
  logger?: DshPluginLogger;
  onDispose?: (callback: () => void) => void;
}

export interface InjectionDeps {
  runContext?: typeof runContextBridge;
  env?: NodeJS.ProcessEnv;
}

interface SessionState {
  lastDigest: string | null;
  lastMarker: string | null;
  injectedOnce: boolean;
  lastTurnKey: string | null;
  diagnostics: Set<string>;
}

interface HandshakeMeta {
  harnessVersion: string | null;
  adapterId: string | null;
  events: string[];
  capabilities: DshHandshakeCapabilities;
}

export const name = PLUGIN_ID;
export const inject: readonly string[] = [];

export function apply(
  ctx: DshPluginContext,
  config?: DshPluginConfig,
): void {
  const resolved = resolveConfig(config);
  if (!resolved.enabled) {
    diagnostic(ctx, "plugin is disabled by configuration");
    return;
  }

  const harnessVersion = detectHarnessVersion(resolved.harnessVersion);
  const hasPreStep = typeof ctx.on === "function";
  const hasShellEnv = typeof ctx.shellEnv?.register === "function";
  const events: string[] = [
    ...(hasPreStep ? [DSH_EVENT_AGENT_PRE_STEP] : []),
    ...(hasShellEnv ? [DSH_EVENT_SHELL_ENV] : []),
  ];
  const capabilities: DshHandshakeCapabilities = {
    sessionStart: hasPreStep,
    workflowState: hasPreStep,
    subagentContext: false,
    dispatchAdmission: "inject",
    shellIdentity: hasShellEnv,
    wait: false,
    commands: false,
    subagentBackground: "unknown",
  };
  const handshake: HandshakeMeta = {
    harnessVersion,
    adapterId: adapterIdForHarnessVersion(harnessVersion),
    events,
    capabilities,
  };

  const disposers: (() => void)[] = [];
  if (hasPreStep) {
    trackDisposable(
      ctx.on?.(DSH_EVENT_AGENT_PRE_STEP, createPreStepHandler(ctx, resolved, handshake)),
      disposers,
    );
  } else {
    diagnostic(ctx, "agent/pre-step is unavailable; context injection disabled");
  }

  if (hasShellEnv) {
    trackDisposable(registerSessionEnv(ctx), disposers);
  } else {
    diagnostic(
      ctx,
      "shellEnv is unavailable; DSH_PHRONIA_CONTEXT_ID is not contributed",
    );
  }

  if (disposers.length > 0 && typeof ctx.onDispose === "function") {
    ctx.onDispose(() => {
      for (const dispose of disposers) dispose();
    });
  }
}

export function createPreStepHandler(
  ctx: DshPluginContext,
  config: ResolvedDshPluginConfig,
  handshake: HandshakeMeta,
  deps: InjectionDeps = {},
): DshPreStepHandler {
  const sessions = new Map<string, SessionState>();
  const runBridge = deps.runContext ?? runContextBridge;
  const env = deps.env ?? process.env;

  return async function preStep(
    rawPayload: unknown,
    next?: () => unknown,
  ): Promise<unknown> {
    const payload = asRecord(rawPayload);
    if (!payload) return next?.();

    const sessionId = sessionIdFromPayload(payload);
    if (!sessionId) {
      diagnostic(ctx, "agent/pre-step payload has no session id; skipping");
      return next?.();
    }
    if (isSubagentPayload(payload)) {
      // Phase 1 never injects child context; child roles use pull-based skills.
      return next?.();
    }

    const state = stateFor(sessions, sessionId);
    const cwd = cwdFromPayload(payload);
    const root = findProjectRoot(cwd, config.projectMarkers);
    if (!root) return next?.();

    const prompt = latestUserText(payload.messages) ?? stringValue(payload.prompt);
    if (promptHasSkipKeyword(prompt, config.skipKeyword)) {
      return next?.();
    }

    const step = numberValue(payload.step);
    const visible =
      state.injectedOnce && state.lastMarker
        ? markerVisible(ctx.sessionProjections, sessionId, state.lastMarker)
        : null;
    const compacted = visible === false;
    const first =
      compacted || !state.injectedOnce || (step !== null && step <= 1);
    const event = first ? "session-start" : "user-prompt";
    const turnKey = `${step ?? "?"}\u0000${event}\u0000${prompt ?? ""}`;
    if (state.lastTurnKey === turnKey) return next?.();

    const signal = signalFromPayload(payload);
    const result = await runBridge(
      {
        event,
        projectRoot: root,
        sessionId,
        cwd,
        prompt,
        harnessVersion: handshake.harnessVersion,
        adapterId: handshake.adapterId,
        step,
        cliPath: config.cliPath,
        timeoutMs: config.timeoutMs,
        ...(signal ? { signal } : {}),
      },
      { env },
    );

    if (!result.ok) {
      diagnoseOnce(
        ctx,
        state,
        result.code,
        `${result.diagnostic} (session ${sessionId})`,
      );
      state.lastTurnKey = turnKey;
      return next?.();
    }

    // Evidence is written on the first successful context call and whenever
    // the capability facts change; the writer compares before replacing.
    const written = writePluginHandshake({
      projectRoot: root,
      harnessVersion: handshake.harnessVersion,
      adapterId: handshake.adapterId,
      events: handshake.events,
      capabilities: handshake.capabilities,
    });
    if (written.error) {
      diagnoseOnce(
        ctx,
        state,
        "handshake-write-failed",
        `could not write plugin evidence: ${written.error}`,
      );
    }

    const rendered = renderContextResponse(result.response, config.maxBytes);
    if (!compacted && state.lastDigest === rendered.digest) {
      state.lastTurnKey = turnKey;
      return next?.();
    }

    applyPhroniaMessage(payload as DshStepPayload, rendered.rendered, { first });
    state.lastDigest = rendered.digest;
    state.lastMarker = rendered.marker;
    state.injectedOnce = true;
    state.lastTurnKey = turnKey;
    return next?.();
  };
}

function stateFor(
  sessions: Map<string, SessionState>,
  sessionId: string,
): SessionState {
  const existing = sessions.get(sessionId);
  if (existing) return existing;
  const created: SessionState = {
    lastDigest: null,
    lastMarker: null,
    injectedOnce: false,
    lastTurnKey: null,
    diagnostics: new Set<string>(),
  };
  sessions.set(sessionId, created);
  return created;
}

function markerVisible(
  service: DshSessionProjectionService | undefined,
  sessionId: string,
  marker: string,
): boolean | null {
  if (!service) return null;
  if (typeof service.has === "function") {
    return service.has(sessionId, marker);
  }
  if (typeof service.get === "function") {
    return projectionContains(service.get(sessionId), marker);
  }
  return null;
}

function projectionContains(
  value: unknown,
  marker: string,
  depth = 0,
): boolean {
  if (depth > 6) return false;
  if (typeof value === "string") return value.includes(marker);
  if (Array.isArray(value)) {
    return value.some((entry) => projectionContains(entry, marker, depth + 1));
  }
  if (isRecord(value)) {
    return Object.values(value).some((entry) =>
      projectionContains(entry, marker, depth + 1),
    );
  }
  return false;
}

function isSubagentPayload(payload: Record<string, unknown>): boolean {
  const agent = asRecord(payload.agent);
  const session = asRecord(agent?.session);
  const header = asRecord(session?.header);
  const kind = stringValue(agent?.type) ?? stringValue(agent?.kind);
  const parentSessionId =
    stringValue(agent?.parentSessionId) ??
    stringValue(session?.parentSessionId) ??
    stringValue(header?.parentSessionId) ??
    stringValue(payload.parentSessionId);
  const parent = stringValue(agent?.parent) ?? asRecord(payload.parent);
  return kind === "subagent" || kind === "child" || parentSessionId !== null || parent !== null;
}

function sessionIdFromPayload(
  payload: Record<string, unknown>,
): string | null {
  const agent = asRecord(payload.agent);
  const session = asRecord(agent?.session);
  const header = asRecord(session?.header);
  return (
    stringValue(header?.id) ??
    stringValue(session?.id) ??
    stringValue(agent?.sessionId) ??
    stringValue(payload.session_id) ??
    stringValue(payload.sessionId) ??
    stringValue(payload.sessionID)
  );
}

function cwdFromPayload(payload: Record<string, unknown>): string {
  const agent = asRecord(payload.agent);
  const session = asRecord(agent?.session);
  const header = asRecord(session?.header);
  return (
    stringValue(payload.cwd) ??
    stringValue(agent?.cwd) ??
    stringValue(session?.cwd) ??
    stringValue(header?.cwd) ??
    process.cwd()
  );
}

function signalFromPayload(
  payload: Record<string, unknown>,
): AbortSignal | undefined {
  const signal = payload.signal;
  return isAbortSignal(signal) ? signal : undefined;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { aborted?: unknown }).aborted === "boolean" &&
    typeof (value as { addEventListener?: unknown }).addEventListener ===
      "function"
  );
}

function diagnoseOnce(
  ctx: DshPluginContext,
  state: SessionState,
  key: string,
  message: string,
): void {
  if (state.diagnostics.has(key)) return;
  state.diagnostics.add(key);
  diagnostic(ctx, message);
}

function diagnostic(ctx: DshPluginContext, message: string): void {
  const text = `[phronia-dsh] ${message}`;
  if (typeof ctx.logger?.warn === "function") {
    ctx.logger.warn(text);
    return;
  }
  process.stderr.write(`${text}\n`);
}

function trackDisposable(
  disposable: DisposableLike,
  disposers: (() => void)[],
): void {
  if (typeof disposable === "function") {
    disposers.push(disposable);
    return;
  }
  if (disposable && typeof disposable.dispose === "function") {
    disposers.push(() => disposable.dispose?.());
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return asRecord(value) !== null;
}

function stringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export type { ContextBridgeResult, DshInbox, DshPluginConfig };

const plugin = { name, inject, apply };
export default plugin;
