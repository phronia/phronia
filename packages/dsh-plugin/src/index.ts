/**
 * `@phronia/dsh` — profile-scoped Cordis plugin for DeepSeek Harness.
 *
 * Phase 1:
 * - `agent/pre-step` session-start/user-prompt injection with digest dedupe
 * - `shellEnv.register` for `DSH_PHRONIA_CONTEXT_ID`
 *
 * Phase 2:
 * - `tools/pre-execute` dispatch admission (`allow` / `deny` / `ask`)
 * - child `agent/pre-step` context push at the subagent's first step
 * - `phronia_wait` over `subagent/end`
 * - `/phronia-status`, `/phronia-finish`, `/phronia-doctor`
 * - runtime evidence and a concrete host-capability line
 *
 * The plugin stays loadable when any optional service is absent: each surface
 * is registered only when the host exposes it, the absence is diagnosed once,
 * and evidence records the capability as false.
 */

import {
  adapterIdForHarnessVersion,
  DSH_EVENT_AGENT_PRE_STEP,
  DSH_EVENT_COMMANDS,
  DSH_EVENT_SHELL_ENV,
  DSH_EVENT_SUBAGENT_END,
  DSH_EVENT_TOOLS_PRE_EXECUTE,
  DSH_EVIDENCE_DISPATCH_TOOL,
  PLUGIN_ID,
  subagentBackgroundForVersion,
  usesCommandResultEnvelope,
} from "./compat.js";
import {
  diagnoseMissingCommands,
  registerCommands,
  type DshCommandsService,
} from "./commands.js";
import {
  resolveConfig,
  type DshPluginConfig,
  type ResolvedDshPluginConfig,
} from "./config.js";
import {
  runContextBridge,
  type ContextBridgeResult,
} from "./context-bridge.js";
import {
  createDispatchTool,
  type DshSubagentsService,
} from "./dispatch.js";
import {
  diagnoseOnce,
  diagnostic,
  type DshPluginLogger,
} from "./diagnostics.js";
import {
  detectHarnessVersion,
  pluginPackageRoot,
} from "./host-version.js";
import {
  buildHandshake,
  writeHandshakeFromMeta,
  type DshHandshakeCapabilities,
  type DshHandshakeMeta,
} from "./handshake.js";
import {
  DispatchInjections,
  withHostCapabilityLine,
} from "./injection.js";
import {
  applyPhroniaMessage,
  injectPhroniaDecision,
  latestUserText,
  promptHasSkipKeyword,
  renderContextResponse,
  type DshInbox,
  type DshStepPayload,
  type RenderedContext,
} from "./messages.js";
import { SettlementLedger } from "./ledger.js";
import {
  isSubagentPayload,
  numberValue,
  sessionIdFromPayload,
  signalFromPayload,
  stringValue,
  asRecord,
  isRecord,
} from "./payload.js";
import {
  registerSessionEnv,
  type DisposableLike,
  type DshShellEnvHost,
} from "./session-env.js";
import { SessionProjectGate, liveCwdOf } from "./session-gate.js";
import {
  createDispatchHandler,
  injectChildFallback,
  type DshPreToolHandler,
} from "./subagent.js";
import type { DshEventHandler, DshToolsService } from "./tools.js";
import {
  createWaitTool,
  type DshSubagentService,
} from "./wait.js";

export type { DshPluginLogger } from "./diagnostics.js";

export interface DshSessionProjectionService {
  /** Whether a prior projection/message is still visible to the model. */
  has?: (sessionId: string, marker: string) => boolean;
  /** Projection content, searched for the marker when `has` is absent. */
  get?: (sessionId: string) => unknown;
}

export type DshPreStepHandler = DshEventHandler;

export type DshCombinedSubagentService = DshSubagentService &
  DshSubagentsService;

export interface DshPluginContext {
  on?: (event: string, handler: DshEventHandler) => DisposableLike;
  shellEnv?: DshShellEnvHost;
  tools?: DshToolsService;
  commands?: DshCommandsService;
  subagents?: DshCombinedSubagentService;
  sessionProjections?: DshSessionProjectionService;
  logger?: DshPluginLogger;
  effect?: (fn: () => () => void) => unknown;
  /** Optional Cordis service lookup; minimal hosts may omit it. */
  get?: (name: string) => unknown;
}

/** Structural slice of dsh's `pluginPackages` service. */
export interface DshPluginPackagesService {
  packageOf?: (
    specifier: string,
    parentURL: string,
  ) => { version?: unknown } | undefined;
}

export interface InjectionDeps {
  runContext?: typeof runContextBridge;
  env?: NodeJS.ProcessEnv;
  registry?: DispatchInjections;
  sessionGate?: SessionProjectGate;
  writeEvidence?: (projectRoot: string, meta: DshHandshakeMeta) => void;
}

interface SessionState {
  lastDigest: string | null;
  lastMarker: string | null;
  injectedOnce: boolean;
  lastTurnKey: string | null;
  diagnostics: Set<string>;
}

export const name = PLUGIN_ID;
export const inject: readonly string[] = [
  "commands",
  "shellEnv",
  "subagents",
  "tools",
  "sessionProjections",
];

export function apply(
  ctx: DshPluginContext,
  config?: DshPluginConfig,
): void {
  const resolved = resolveConfig(config);
  if (!resolved.enabled) {
    diagnostic(ctx, "plugin is disabled by configuration");
    return;
  }

  const harnessVersion = detectHarnessVersion({
    explicit: resolved.harnessVersion,
    packageVersion: (packageName) =>
      hostPackageVersion(ctx, packageName),
    packageRoot: pluginPackageRoot(),
  });
  const hasPreStep = typeof ctx.on === "function";
  const hasShellEnv = typeof ctx.shellEnv?.register === "function";
  const hasTools = hasPreStep && typeof ctx.tools?.register === "function";
  const hasCommands = typeof ctx.commands?.register === "function";

  const events: string[] = [];
  const capabilities: DshHandshakeCapabilities = {
    sessionStart: false,
    workflowState: false,
    subagentContext: false,
    dispatchAdmission: "inject",
    shellIdentity: hasShellEnv,
    dispatch: false,
    wait: false,
    commands: false,
    subagentBackground: subagentBackgroundForVersion(harnessVersion),
  };
  const handshake: DshHandshakeMeta = {
    harnessVersion,
    adapterId: adapterIdForHarnessVersion(harnessVersion),
    events,
    capabilities,
  };

  const registry = new DispatchInjections();
  const seen = new Set<string>();
  const disposers: (() => void)[] = [];
  // One per-session authority for "this working tree is a Phronia project".
  // Every surface reads it; shell/env is the only one that runs between turns.
  const sessionGate = new SessionProjectGate({
    projectMarkers: resolved.projectMarkers,
  });
  disposers.push(() => sessionGate.clear());
  const writeEvidence = (projectRoot: string): void => {
    const written = writeHandshakeFromMeta(projectRoot, handshake);
    if (written.error) {
      diagnoseOnce(
        seen,
        ctx,
        "handshake-write-failed",
        `could not write plugin evidence: ${written.error}`,
      );
    }
  };

  if (hasShellEnv) {
    try {
      trackDisposable(
        registerSessionEnv(ctx, {
          gate: sessionGate,
          resolveCwd: (value) => liveCwdOf(ctx, value),
        }),
        disposers,
      );
      events.push(DSH_EVENT_SHELL_ENV);
    } catch (error) {
      capabilities.shellIdentity = false;
      diagnostic(
        ctx,
        `shellEnv registration failed: ${errorMessage(error)}; DSH_PHRONIA_CONTEXT_ID is not contributed`,
      );
    }
  } else {
    diagnostic(
      ctx,
      "shellEnv is unavailable; DSH_PHRONIA_CONTEXT_ID is not contributed",
    );
  }

  // The settlement ledger must subscribe before any dispatch can start. It is
  // the replay authority for a late `phronia_wait`; `subagent/end` itself is
  // live-only. Registered independently of the tools service so evidence still
  // records the settlement listener on a degraded profile.
  const ledger = new SettlementLedger();
  let ledgerListening = false;
  if (hasPreStep) {
    try {
      trackDisposable(
        ctx.on?.(DSH_EVENT_SUBAGENT_END, (payload) => {
          ledger.recordEnd(payload);
        }),
        disposers,
      );
      ledgerListening = true;
    } catch (error) {
      diagnostic(
        ctx,
        `subagent/end ledger registration failed: ${errorMessage(error)}; phronia_wait cannot replay a late settlement`,
      );
    }
  }
  const disposeLedger = (): void => ledger.clear();
  disposers.push(disposeLedger);

  if (hasTools) {
    try {
      const handler = createDispatchHandler(ctx, resolved, handshake, {
        registry,
        writeEvidence: (root, meta) => writeHandshakeFromMeta(root, meta),
      });
      trackDisposable(ctx.on?.(DSH_EVENT_TOOLS_PRE_EXECUTE, handler), disposers);
      events.push(DSH_EVENT_TOOLS_PRE_EXECUTE);
      capabilities.subagentContext = true;
      // The admission proof lives in `test/subagent.test.ts`: a fake host that
      // creates a child only on `accept` creates none for a policy `deny`.
      // Evidence may claim `block` only while that proof holds.
      capabilities.dispatchAdmission = resolved.dispatchAdmission;
    } catch (error) {
      diagnostic(
        ctx,
        `tools/pre-execute registration failed: ${errorMessage(error)}; sub-agent context stays pull-based`,
      );
    }
  } else {
    diagnostic(
      ctx,
      "tools service is unavailable; dispatch admission is not enforced and phronia_wait is not registered",
    );
  }

  if (hasTools) {
    try {
      const wait = createWaitTool(ctx, resolved, {
        ledger,
        isPhroniaSession: (sessionId, cwd) =>
          sessionGate.isPhroniaSession(sessionId, cwd),
        resolveCwd: (value) => liveCwdOf(ctx, value),
      });
      trackDisposable(ctx.tools?.register?.(wait.definition), disposers);
      disposers.push(wait.disposeAll);
      if (ledgerListening) events.push(DSH_EVENT_SUBAGENT_END);
      capabilities.wait = true;
    } catch (error) {
      diagnostic(
        ctx,
        `phronia_wait registration failed: ${errorMessage(error)}; dispatch foreground instead`,
      );
    }
  }

  if (hasTools && typeof ctx.subagents?.startActivation === "function") {
    try {
      const dispatch = createDispatchTool(
        { subagents: ctx.subagents, logger: ctx.logger },
        resolved,
        handshake,
        {
          registry,
          ledger,
          observeProjectRoot: (sessionId, cwd) =>
            sessionGate.observe(sessionId, cwd),
          writeEvidence: (root, meta) => writeHandshakeFromMeta(root, meta),
          resolveCwd: (value) => liveCwdOf(ctx, value),
        },
      );
      trackDisposable(ctx.tools?.register?.(dispatch.definition), disposers);
      events.push(DSH_EVIDENCE_DISPATCH_TOOL);
      capabilities.dispatch = true;
    } catch (error) {
      diagnostic(
        ctx,
        `phronia_dispatch registration failed: ${errorMessage(error)}; use the native subagent tool`,
      );
    }
  } else if (hasTools) {
    diagnostic(
      ctx,
      "subagents.startActivation is unavailable; phronia_dispatch is not registered and the native subagent fallback is the dispatch path",
    );
  }

  if (hasCommands) {
    try {
      const dispose = registerCommands(ctx, resolved, {
        commandResultEnvelope:
          harnessVersion === null
            ? undefined
            : usesCommandResultEnvelope(harnessVersion),
      });
      if (dispose) disposers.push(dispose);
      events.push(DSH_EVENT_COMMANDS);
      capabilities.commands = true;
    } catch (error) {
      diagnostic(
        ctx,
        `command registration failed: ${errorMessage(error)}; /phronia-* commands are unavailable`,
      );
    }
  } else {
    diagnoseMissingCommands(ctx);
  }

  if (hasPreStep) {
    try {
      trackDisposable(
        ctx.on?.(
          DSH_EVENT_AGENT_PRE_STEP,
          createPreStepHandler(ctx, resolved, handshake, {
            registry,
            sessionGate,
            writeEvidence: (root) => writeEvidence(root),
          }),
        ),
        disposers,
      );
      events.push(DSH_EVENT_AGENT_PRE_STEP);
      capabilities.sessionStart = true;
      capabilities.workflowState = true;
    } catch (error) {
      diagnostic(
        ctx,
        `agent/pre-step registration failed: ${errorMessage(error)}; context injection disabled`,
      );
    }
  } else {
    diagnostic(ctx, "agent/pre-step is unavailable; context injection disabled");
  }

  if (disposers.length > 0 && typeof ctx.effect === "function") {
    ctx.effect(() => () => {
      for (const dispose of disposers) dispose();
    });
  }
}

export function createPreStepHandler(
  ctx: DshPluginContext,
  config: ResolvedDshPluginConfig,
  handshake: DshHandshakeMeta,
  deps: InjectionDeps = {},
): DshPreStepHandler {
  const sessions = new Map<string, SessionState>();
  const runBridge = deps.runContext ?? runContextBridge;
  const env = deps.env ?? process.env;
  const registry = deps.registry ?? new DispatchInjections();
  const sessionGate =
    deps.sessionGate ??
    new SessionProjectGate({ projectMarkers: config.projectMarkers });
  const writeEvidence = (root: string): void => {
    if (deps.writeEvidence) {
      deps.writeEvidence(root, handshake);
      return;
    }
    writeHandshakeFromMeta(root, handshake);
  };
  const childSeen = new Set<string>();
  const childInjected = new Set<string>();

  return async function preStep(
    rawPayload: unknown,
    next?: () => unknown,
  ): Promise<unknown> {
    const payload = asRecord(rawPayload);
    if (!payload) return next?.();

    const sessionId = sessionIdFromPayload(payload);
    if (!sessionId) {
      diagnostic(
        ctx,
        `agent/pre-step payload has no session id; keys=${Object.keys(payload).join(
          ",",
        )}; hasAgent=${payload.agent !== undefined}`,
      );
      return next?.();
    }

    if (isSubagentPayload(payload)) {
      const childCwd = liveCwdOf(ctx, payload);
      if (childCwd !== null) sessionGate.observe(sessionId, childCwd);
      const childRender: { value: RenderedContext | null } = { value: null };
      await injectChildFallback(payload, ctx, config, handshake, {
        runContext: runBridge,
        env,
        registry,
        observeProjectRoot: (childSessionId, childCwd) =>
          sessionGate.observe(childSessionId, childCwd),
        writeEvidence: (root) => writeEvidence(root),
        seen: childSeen,
        injected: childInjected,
        onRendered: (rendered) => {
          childRender.value = rendered;
        },
        resolveCwd: (value) => liveCwdOf(ctx, value),
      });
      const decision = await next?.();
      const rendered = childRender.value;
      return rendered
        ? injectPhroniaDecision(decision, rendered.rendered, { first: true })
        : decision;
    }

    // A session without a cwd cannot be proven to belong to a Phronia project;
    // stay inert instead of classifying it by the process directory.
    const cwd = liveCwdOf(ctx, payload);
    if (cwd === null) return next?.();

    const state = stateFor(sessions, sessionId);
    const root = sessionGate.observe(sessionId, cwd);
    if (!root) return next?.();

    const prompt = latestUserText(payload.messages) ?? stringValue(payload.prompt);
    if (promptHasSkipKeyword(prompt, config.skipKeyword)) {
      return next?.();
    }

    const step = numberValue(payload.step);
    const session = asRecord(asRecord(payload.agent)?.session);
    const visible =
      state.injectedOnce && state.lastMarker
        ? markerVisible(
            ctx.sessionProjections,
            sessionId,
            state.lastMarker,
            session,
          )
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
      // Aborted context is not a defect; do not spam the host log.
      if (result.code !== "aborted") {
        diagnoseOnceFor(
          ctx,
          state,
          result.code,
          `${result.diagnostic} (session ${sessionId})`,
        );
      }
      state.lastTurnKey = turnKey;
      return next?.();
    }

    writeEvidence(root);

    const response = withHostCapabilityLine(
      result.response,
      handshake.capabilities,
    );
    const rendered = renderContextResponse(response, config.maxBytes);
    if (!compacted && state.lastDigest === rendered.digest) {
      state.lastTurnKey = turnKey;
      return next?.();
    }

    applyPhroniaMessage(payload as DshStepPayload, rendered.rendered, { first });
    state.lastDigest = rendered.digest;
    state.lastMarker = rendered.marker;
    state.injectedOnce = true;
    state.lastTurnKey = turnKey;
    const decision = await next?.();
    return injectPhroniaDecision(decision, rendered.rendered, { first });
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
  session?: Record<string, unknown> | null,
): boolean | null {
  const deriveMessages = session?.deriveMessages;
  if (typeof deriveMessages === "function") {
    try {
      const messages = deriveMessages.call(session);
      if (Array.isArray(messages)) {
        return projectionContains(messages, marker);
      }
    } catch {
      // Fall through to legacy projection services while a session is closing.
    }
  }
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

function diagnoseOnceFor(
  ctx: DshPluginContext,
  state: SessionState,
  key: string,
  message: string,
): void {
  diagnoseOnce(state.diagnostics, ctx, key, message);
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Ask dsh's deterministic package lookup first. The service is optional: a
 * minimal host without it falls through to module resolution in
 * `host-version.ts`, so absent access must never fail plugin activation.
 */
function hostPackageVersion(
  ctx: DshPluginContext,
  packageName: string,
): string | null {
  try {
    const service = ctx.get?.("pluginPackages") as
      | DshPluginPackagesService
      | undefined;
    const resolved = service?.packageOf?.(packageName, import.meta.url);
    return typeof resolved?.version === "string" ? resolved.version : null;
  } catch {
    return null;
  }
}

export type {
  ContextBridgeResult,
  DshInbox,
  DshPluginConfig,
  DshPreToolHandler,
};
export type { DshSubagentsService } from "./dispatch.js";
export { SettlementLedger } from "./ledger.js";

const plugin = { name, inject, apply };
export default plugin;

// Keep the handshake builder reachable for tests that assert the evidence
// shape without writing a file.
export { buildHandshake };
