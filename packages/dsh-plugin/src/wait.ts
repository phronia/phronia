/**
 * `phronia_wait` — ledger-first child settlement.
 *
 * Resolution order:
 *   1. `subagent_id` -> the plugin-global settlement ledger.
 *   2. `name` -> the ledger's parent-scoped dispatch map, then the host catalog.
 *   3. A recorded settlement is returned immediately, even when the child
 *      settled before the parent called wait.
 *   4. Otherwise the tool subscribes to the live direct-child `subagent/end`
 *      and returns on that settlement.
 *   5. An unknown or cross-parent child fails closed with a reason.
 *
 * The tool never polls, sleeps, calls `job_output`, or lists agents repeatedly.
 * The host `timeoutMs` is a last-resort guard, not the primary path.
 */

import type { DiagnosticSink } from "./diagnostics.js";
import type { ResolvedDshPluginConfig } from "./config.js";
import { cwdOf, sessionIdOf } from "./session-gate.js";
import { DSH_EVENT_SUBAGENT_END } from "./compat.js";
import {
  settlementStateOf,
  SettlementLedger,
  type Settlement,
  type SettlementState,
} from "./ledger.js";
import {
  asRecord,
  isAbortSignal,
  parentSessionIdFromPayload,
  sessionIdFromPayload,
  stringValue,
} from "./payload.js";
import type {
  DisposableLike,
  DshEventHandler,
  DshToolDefinition,
  DshToolsService,
} from "./tools.js";

export type WaitState = SettlementState;

export interface DshSubagentEntry {
  id?: string;
  sessionId?: string;
  session_id?: string;
  childId?: string;
  name?: string;
  parentSessionId?: string;
  stopReason?: string;
  status?: string;
  state?: string;
  result?: unknown;
  reportPath?: string;
  report_path?: string;
}

export interface DshSubagentCatalogEntry {
  id?: string;
  name?: string;
  path?: string;
  parentId?: string;
  depth?: number;
  kind?: string;
}

export interface DshSubagentService {
  get?: (
    id: string,
  ) =>
    | DshSubagentEntry
    | null
    | Promise<DshSubagentEntry | null>;
  resolve?: (
    name: string,
  ) =>
    | DshSubagentEntry
    | null
    | Promise<DshSubagentEntry | null>;
  list?: () =>
    | readonly DshSubagentEntry[]
    | Promise<readonly DshSubagentEntry[]>;
  /**
   * Official dsh discovery: recursively list parent-catalog children under a
   * root session. Used once to prove an id/name belongs to this parent and to
   * fail closed on an unknown child without polling.
   */
  listDescendants?: (
    rootSessionId: string,
    signal?: AbortSignal,
  ) =>
    | readonly DshSubagentCatalogEntry[]
    | Promise<readonly DshSubagentCatalogEntry[]>;
}

/** Where a wait result came from. `ledger` is the replayable Phronia record. */
export type WaitSource = "ledger" | "host" | "live" | "unknown";

export interface WaitToolResult {
  subagentId: string;
  state: WaitState;
  reason?: string;
  reportPath?: string;
  source?: WaitSource;
}

export interface WaitHost extends DiagnosticSink {
  on?: (event: string, handler: DshEventHandler) => DisposableLike;
  tools?: DshToolsService;
  subagents?: DshSubagentService;
}

export interface WaitRuntime {
  definition: DshToolDefinition;
  /** Dispose every in-flight settlement listener. */
  disposeAll: () => void;
  /** Number of listeners currently waiting (test/observability hook). */
  pending: () => number;
}

export interface WaitDeps {
  on?: (event: string, handler: DshEventHandler) => DisposableLike;
  subagents?: DshSubagentService;
  /** Plugin-global settlement ledger registered in `apply`. */
  ledger?: SettlementLedger;
  /** Session-gate lookup; absent keeps the pre-gate behavior for unit tests. */
  isPhroniaSession?: (
    sessionId: string,
    cwd?: string | null,
  ) => boolean;
  /** Resolve the live session directory; defaults to payload/header metadata. */
  resolveCwd?: (execution: unknown) => string | null;
}

const WAIT_TOOL_NAME = "phronia_wait";
const WAIT_INPUT_SCHEMA = {
  type: "object",
  properties: {
    subagent_id: {
      type: "string",
      description:
        "Direct child session id returned by phronia_dispatch or the subagent tool",
    },
    name: {
      type: "string",
      description: "Direct child name (requires the host subagent catalog)",
    },
  },
  additionalProperties: false,
} as const;
const WAIT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    subagentId: { type: "string" },
    state: {
      type: "string",
      enum: [
        "completed",
        "failed",
        "aborted",
        "refused",
        "max-tokens",
        "unknown",
      ],
    },
    reason: { type: "string" },
    reportPath: { type: "string" },
    source: {
      type: "string",
      enum: ["ledger", "host", "live", "unknown"],
    },
  },
  required: ["subagentId", "state"],
  additionalProperties: false,
} as const;

export function createWaitTool(
  host: WaitHost,
  _config: ResolvedDshPluginConfig,
  deps: WaitDeps = {},
): WaitRuntime {
  const registerEvent = deps.on ?? host.on;
  const subagents = deps.subagents ?? host.subagents;
  const ledger = deps.ledger;
  const resolveCwd = deps.resolveCwd ?? cwdOf;
  const pending = new Map<string, () => void>();

  const definition: DshToolDefinition = {
    name: WAIT_TOOL_NAME,
    description:
      "Wait for a direct Phronia sub-agent to settle. Pass the child session id returned by phronia_dispatch. Returns the terminal state, reason, report path, and whether the result came from the replayable ledger. Fails closed on any non-success state.",
    parameters: WAIT_INPUT_SCHEMA,
    output: {
      schema: WAIT_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [
        { type: "text", text: JSON.stringify(value) },
      ],
    },
    isConcurrencySafe: () => true,
    // A child spawned by the plain `subagent` tool may settle before the parent
    // calls wait and may not expose a catalog settlement record. The host
    // timeout policy aborts exec.signal, and the waiter returns a fail-closed
    // `aborted` result instead of hanging forever. The ledger path normally
    // returns well before this guard.
    timeoutMs: 120_000,
    execute: async (rawInput: unknown, rawContext?: unknown) => {
      const input = asRecord(rawInput);
      const callerSessionId = sessionIdOf(rawContext);
      if (
        callerSessionId !== null &&
        deps.isPhroniaSession !== undefined &&
        !deps.isPhroniaSession(callerSessionId, resolveCwd(rawContext))
      ) {
        return {
          subagentId: "",
          state: "unknown",
          reason:
            "no .phronia project root was found from the calling session",
          source: "unknown",
        } satisfies WaitToolResult;
      }
      const idValue =
        stringValue(input?.subagent_id) ??
        stringValue(input?.subagentId) ??
        stringValue(input?.session_id) ??
        stringValue(input?.sessionId) ??
        stringValue(input?.id);
      const nameValue =
        stringValue(input?.name) ??
        stringValue(input?.subagent_name) ??
        stringValue(input?.subagentName) ??
        stringValue(input?.subagent);
      const requested = idValue ?? nameValue;
      if (!requested) {
        return {
          subagentId: "",
          state: "unknown",
          reason: "subagent_id is required",
          source: "unknown",
        } satisfies WaitToolResult;
      }

      const context = asRecord(rawContext);
      const parent = parentSessionIdOfContext(context, input);

      // 1. Ledger by child id: a late wait returns the real terminal state.
      if (idValue) {
        const recorded = ledger?.getById(idValue, parent) ?? null;
        if (recorded) return settlementToWait(recorded, "ledger");
        const owner = ledger?.parentOf(idValue) ?? null;
        if (owner !== null && parent !== null && owner !== parent) {
          return {
            subagentId: idValue,
            state: "unknown",
            reason: "subagent belongs to a different parent session",
            source: "unknown",
          } satisfies WaitToolResult;
        }
      }

      // 2. Ledger by name (dispatch record), then the live/catalog path.
      let nameResolvedId: string | null = null;
      if (!idValue && nameValue) {
        const recorded = ledger?.getByName(nameValue, parent) ?? null;
        if (recorded) return settlementToWait(recorded, "ledger");
        // A dispatch under this parent is ours even if another parent recorded
        // the same display name.
        nameResolvedId = ledger?.dispatchIdByName(nameValue, parent) ?? null;
        if (nameResolvedId) {
          const byId = ledger?.getById(nameResolvedId, parent) ?? null;
          if (byId) return settlementToWait(byId, "ledger");
        } else {
          const owner = ledger?.parentOfName(nameValue) ?? null;
          if (owner !== null && parent !== null && owner !== parent) {
            return {
              subagentId: nameValue,
              state: "unknown",
              reason: "subagent name belongs to a different parent session",
              source: "unknown",
            } satisfies WaitToolResult;
          }
        }
      }

      // 3. One catalog read proves an id/name belongs to this parent. This is
      // how an unknown child fails closed instead of waiting for the timeout.
      let resolvedId = idValue ?? nameResolvedId;
      if (resolvedId) {
        if (!ledger?.has(resolvedId)) {
          const catalog = await catalogLookup(subagents, parent, {
            id: resolvedId,
          });
          if (catalog.checked && !catalog.found) {
            return {
              subagentId: resolvedId,
              state: "unknown",
              reason: `no subagent with id ${resolvedId} under the parent session`,
              source: "unknown",
            } satisfies WaitToolResult;
          }
        }
      } else if (nameValue) {
        const catalog = await catalogLookup(subagents, parent, {
          name: nameValue,
        });
        if (catalog.checked) {
          if (catalog.found && catalog.id) {
            resolvedId = catalog.id;
          } else {
            return {
              subagentId: nameValue,
              state: "unknown",
              reason:
                catalog.reason ??
                `no subagent named ${nameValue} under the parent session`,
              source: "unknown",
            } satisfies WaitToolResult;
          }
        }
      }

      const resolution = await resolveSubagent(
        subagents,
        {
          id: resolvedId,
          name: resolvedId ? null : nameValue,
        },
        parent,
      );
      if (resolution.entry === null) {
        return {
          subagentId: resolution.id ?? requested,
          state: "unknown",
          reason: resolution.reason,
          source: "unknown",
        } satisfies WaitToolResult;
      }
      const childId = resolution.id;
      const settled = await existingSettlement(subagents, childId);
      if (settled) return { ...settled, source: "host" };

      const signal =
        abortSignal(context?.signal) ?? abortSignal(input?.signal);
      if (signal?.aborted) {
        return {
          subagentId: childId,
          state: "aborted",
          reason: "wait aborted",
          source: "unknown",
        } satisfies WaitToolResult;
      }

      if (typeof registerEvent !== "function") {
        return {
          subagentId: childId,
          state: "unknown",
          reason: "subagent/end is unavailable",
          source: "unknown",
        } satisfies WaitToolResult;
      }

      return new Promise<WaitToolResult>((resolve) => {
        let done = false;
        const listeners: { dispose?: () => void } = {};
        const key = `${childId}\u0000${Math.random().toString(36).slice(2)}`;
        const cleanup = (): void => {
          pending.delete(key);
          listeners.dispose?.();
          signal?.removeEventListener?.("abort", onAbort);
        };
        const finish = (result: WaitToolResult): void => {
          if (done) return;
          done = true;
          cleanup();
          resolve(result);
        };
        const onAbort = (): void => {
          finish({
            subagentId: childId,
            state: "aborted",
            reason: "wait aborted",
            source: "unknown",
          });
        };
        signal?.addEventListener?.("abort", onAbort, { once: true });

        const disposable = registerEvent(DSH_EVENT_SUBAGENT_END, (payload) => {
          const record = asRecord(payload);
          if (!record) return;
          const eventChild = childIdFromEvent(record);
          if (eventChild !== null && eventChild !== childId) return;
          const eventParent = parentSessionIdFromPayload(record);
          if (eventParent !== null && parent !== null && eventParent !== parent) {
            return;
          }
          finish({
            ...settlementResult(eventChild ?? childId, record),
            source: "live",
          });
        });
        listeners.dispose =
          typeof disposable === "function"
            ? disposable
            : () => disposable?.dispose?.();
        pending.set(key, () =>
          finish({
            subagentId: childId,
            state: "aborted",
            reason: "wait disposed",
            source: "unknown",
          }),
        );
      });
    },
  };

  return {
    definition,
    disposeAll: () => {
      for (const cleanup of [...pending.values()]) cleanup();
      pending.clear();
    },
    pending: () => pending.size,
  };
}

export function terminalStateOf(payload: Record<string, unknown>): WaitState {
  return settlementStateOf(payload);
}

export function settlementResult(
  childId: string,
  payload: Record<string, unknown>,
): WaitToolResult {
  const state = settlementStateOf(payload);
  const result = asRecord(payload.result) ?? asRecord(payload.output);
  const reason =
    firstString(
      payload.stopReason,
      payload.stop_reason,
      payload.reason,
      payload.status,
      payload.state,
      payload.outcome,
      result?.stopReason,
      result?.reason,
      result?.status,
    ) ?? (state === "completed" ? undefined : state);
  const reportPath = firstString(
    payload.reportPath,
    payload.report_path,
    payload.path,
    result?.reportPath,
    result?.report_path,
  );
  return {
    subagentId: childId,
    state,
    ...(reason ? { reason } : {}),
    ...(reportPath ? { reportPath } : {}),
  };
}

function settlementToWait(
  settlement: Settlement,
  source: WaitSource,
): WaitToolResult {
  return {
    subagentId: settlement.childId,
    state: settlement.state,
    ...(settlement.reason ? { reason: settlement.reason } : {}),
    ...(settlement.reportPath ? { reportPath: settlement.reportPath } : {}),
    source,
  };
}

interface CatalogLookup {
  /** Whether the catalog could be read; false means "cannot prove". */
  checked: boolean;
  found: boolean;
  id?: string;
  reason?: string;
}

/**
 * Read the parent catalog once to prove a child belongs to this parent or to
 * fail closed on an unknown id/name. An unavailable catalog is not a proof and
 * leaves the live `subagent/end` path available.
 */
async function catalogLookup(
  service: DshSubagentService | undefined,
  parent: string | null,
  request: { id?: string; name?: string },
): Promise<CatalogLookup> {
  if (!service || typeof service.listDescendants !== "function") {
    return { checked: false, found: false };
  }
  if (!parent) return { checked: false, found: false };
  let entries: readonly DshSubagentCatalogEntry[];
  try {
    entries = await service.listDescendants(parent);
  } catch {
    return { checked: false, found: false };
  }
  const rows = entries.filter(
    (entry) =>
      stringValue(entry.id) !== null &&
      (entry.kind === undefined || entry.kind === "child") &&
      // Wait resolves direct children only; a deeper id/name is not a valid
      // settlement target for this parent.
      (entry.depth === undefined || entry.depth === 1) &&
      (entry.parentId === undefined || entry.parentId === parent),
  );
  if (request.id) {
    const found = rows.some((entry) => stringValue(entry.id) === request.id);
    return { checked: true, found, ...(found ? { id: request.id } : {}) };
  }
  const name = request.name ?? "";
  const matches = rows.filter((entry) => {
    const candidate = stringValue(entry.name);
    const path = stringValue(entry.path);
    return (
      candidate === name ||
      path === name ||
      path?.split("/").pop() === name
    );
  });
  if (matches.length === 1) {
    const id = stringValue(matches[0].id) ?? undefined;
    return { checked: true, found: id !== undefined, ...(id ? { id } : {}) };
  }
  return {
    checked: true,
    found: false,
    ...(matches.length > 1
      ? { reason: "ambiguous subagent name; use a session id" }
      : {}),
  };
}

interface ResolvedSubagent {
  id: string;
  entry: DshSubagentEntry | null;
  reason?: string;
}

async function resolveSubagent(
  service: DshSubagentService | undefined,
  request: { id: string | null; name: string | null },
  parent: string | null,
): Promise<ResolvedSubagent> {
  if (request.id) {
    if (typeof service?.get === "function") {
      const entry = await service.get(request.id);
      if (entry) {
        const mismatch = parentMismatch(entry, parent);
        if (mismatch) {
          return { id: entryId(entry) ?? request.id, entry: null, reason: mismatch };
        }
        return { id: entryId(entry) ?? request.id, entry };
      }
    }
    // A session id does not require the catalog.
    return { id: request.id, entry: { id: request.id } };
  }

  const name = request.name ?? "";
  if (!service) {
    return {
      id: name,
      entry: null,
      reason:
        "name resolution requires the host subagent catalog; pass the child session id instead",
    };
  }
  if (typeof service.resolve === "function") {
    const entry = await service.resolve(name);
    if (entry) {
      const mismatch = parentMismatch(entry, parent);
      if (mismatch) {
        return { id: entryId(entry) ?? name, entry: null, reason: mismatch };
      }
      return { id: entryId(entry) ?? name, entry };
    }
  }
  if (typeof service.list === "function") {
    const entries = await service.list();
    const matches = entries.filter(
      (entry) => entryId(entry) === name || entry.name === name,
    );
    if (matches.length > 1) {
      const scoped = parent
        ? matches.filter((entry) => entry.parentSessionId === parent)
        : matches;
      if (scoped.length !== 1) {
        return {
          id: name,
          entry: null,
          reason: "ambiguous subagent name; use a session id",
        };
      }
      const chosen = scoped[0];
      return { id: entryId(chosen) ?? name, entry: chosen };
    }
    const chosen = matches[0];
    if (chosen) {
      const mismatch = parentMismatch(chosen, parent);
      if (mismatch) {
        return { id: entryId(chosen) ?? name, entry: null, reason: mismatch };
      }
      return { id: entryId(chosen) ?? name, entry: chosen };
    }
  }
  return {
    id: name,
    entry: null,
    reason: `no subagent named ${name} in the host catalog`,
  };
}

async function existingSettlement(
  service: DshSubagentService | undefined,
  childId: string,
): Promise<WaitToolResult | null> {
  if (!service || typeof service.get !== "function") return null;
  const entry = await service.get(childId);
  if (!entry) return null;
  const state = entry.stopReason ?? entry.status ?? entry.state;
  if (!state) return null;
  const result = settlementResult(childId, {
    ...entry,
    result: entry.result,
    stopReason: state,
    reason: state,
  });
  return result.state === "unknown" ? null : result;
}

function parentMismatch(
  entry: DshSubagentEntry,
  parent: string | null,
): string | null {
  if (parent && entry.parentSessionId && entry.parentSessionId !== parent) {
    return "subagent belongs to a different parent session";
  }
  return null;
}

function parentSessionIdOfContext(
  context: Record<string, unknown> | null,
  input: Record<string, unknown> | null,
): string | null {
  if (context) {
    return (
      sessionIdFromPayload(context) ??
      parentSessionIdFromPayload(context) ??
      stringValue(context.sessionId) ??
      stringValue(context.sessionID) ??
      stringValue(context.parentSessionId)
    );
  }
  return (
    stringValue(input?.parent_session_id) ??
    stringValue(input?.parentSessionId)
  );
}

function childIdFromEvent(payload: Record<string, unknown>): string | null {
  // Official `SubagentRunEndInfo` identifies the child with `id`; keep the
  // structural aliases for hosts that use a more explicit field name.
  return (
    stringValue(payload.id) ??
    stringValue(payload.childId) ??
    stringValue(payload.child_id) ??
    stringValue(payload.subagentId) ??
    stringValue(payload.subagent_id) ??
    sessionIdFromPayload(payload)
  );
}

function entryId(entry: DshSubagentEntry): string | null {
  return (
    stringValue(entry.id) ??
    stringValue(entry.sessionId) ??
    stringValue(entry.session_id) ??
    stringValue(entry.childId)
  );
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = stringValue(value);
    if (text) return text;
  }
  return undefined;
}

function abortSignal(value: unknown): AbortSignal | undefined {
  return isAbortSignal(value) ? value : undefined;
}
