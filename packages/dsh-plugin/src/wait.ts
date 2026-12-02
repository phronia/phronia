/**
 * `phronia_wait` — event-driven child settlement.
 *
 * The tool subscribes to the direct child's `subagent/end` before waiting and
 * resolves on the first matching settlement. It never polls, sleeps, calls
 * `job_output`, or lists agents repeatedly. A settlement from a different
 * parent session is ignored; a stale or ambiguous name is fail-closed.
 */

import type { DiagnosticSink } from "./diagnostics.js";
import type { ResolvedDshPluginConfig } from "./config.js";
import { DSH_EVENT_SUBAGENT_END } from "./compat.js";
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

export type WaitState =
  | "completed"
  | "failed"
  | "aborted"
  | "refused"
  | "max-tokens"
  | "unknown";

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
}

export interface WaitToolResult {
  subagentId: string;
  state: WaitState;
  reason?: string;
  reportPath?: string;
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
}

const WAIT_TOOL_NAME = "phronia_wait";
const WAIT_INPUT_SCHEMA = {
  type: "object",
  properties: {
    subagent_id: {
      type: "string",
      description: "Direct child session id returned by the subagent tool",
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
  const pending = new Map<string, () => void>();

  const definition: DshToolDefinition = {
    name: WAIT_TOOL_NAME,
    description:
      "Wait for a direct Phronia sub-agent to settle. Returns its session id, terminal state, reason, and report path. Fails closed on any non-success state.",
    parameters: WAIT_INPUT_SCHEMA,
    output: {
      schema: WAIT_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [
        { type: "text", text: JSON.stringify(value) },
      ],
    },
    isConcurrencySafe: () => true,
    // A child spawned by the plain `subagent` tool may settle before the
    // parent calls wait and may not expose a catalog settlement record. The
    // host timeout policy aborts exec.signal, and the waiter returns a
    // fail-closed `aborted` result instead of hanging forever.
    timeoutMs: 120_000,
    execute: async (rawInput: unknown, rawContext?: unknown) => {
      const input = asRecord(rawInput);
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
        } satisfies WaitToolResult;
      }

      const context = asRecord(rawContext);
      const parent =
        parentSessionIdFromPayload(context ?? {}) ??
        stringValue(context?.sessionId) ??
        stringValue(context?.parentSessionId) ??
        stringValue(input?.parent_session_id) ??
        stringValue(input?.parentSessionId);
      const resolution = await resolveSubagent(
        subagents,
        { id: idValue, name: idValue ? null : nameValue },
        parent,
      );
      if (resolution.entry === null) {
        return {
          subagentId: resolution.id ?? requested,
          state: "unknown",
          reason: resolution.reason,
        } satisfies WaitToolResult;
      }
      const childId = resolution.id;
      const settled = await existingSettlement(subagents, childId);
      if (settled) return settled;

      const signal =
        abortSignal(context?.signal) ?? abortSignal(input?.signal);
      if (signal?.aborted) {
        return {
          subagentId: childId,
          state: "aborted",
          reason: "wait aborted",
        } satisfies WaitToolResult;
      }

      if (typeof registerEvent !== "function") {
        return {
          subagentId: childId,
          state: "unknown",
          reason: "subagent/end is unavailable",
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
          finish(settlementResult(eventChild ?? childId, record));
        });
        listeners.dispose =
          typeof disposable === "function"
            ? disposable
            : () => disposable?.dispose?.();
        pending.set(key, () => finish({
          subagentId: childId,
          state: "aborted",
          reason: "wait disposed",
        }));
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
  const result = asRecord(payload.result) ?? asRecord(payload.output);
  // Official `SubagentRunEndInfo` carries a terminal `stopReason`. Keep the
  // structural fallbacks for hosts that expose `reason`/`status` instead.
  const reason =
    stringValue(payload.stopReason) ??
    stringValue(payload.stop_reason) ??
    stringValue(payload.reason) ??
    stringValue(payload.status) ??
    stringValue(payload.state) ??
    stringValue(payload.outcome) ??
    stringValue(result?.stopReason) ??
    stringValue(result?.reason) ??
    stringValue(result?.status) ??
    stringValue(result?.state) ??
    stringValue(result?.outcome);
  const normalized = reason?.toLowerCase().replace(/[\s_]+/g, "-") ?? "";

  if (
    result?.maxTokens === true ||
    result?.max_tokens === true ||
    normalized.includes("max-token") ||
    (normalized.includes("max") && normalized.includes("token"))
  ) {
    return "max-tokens";
  }
  if (result?.refusal === true || result?.refused === true || normalized.includes("refus")) {
    return "refused";
  }
  if (normalized.includes("abort") || normalized.includes("cancel")) {
    return "aborted";
  }
  if (
    payload.error !== undefined ||
    result?.error !== undefined ||
    normalized.includes("fail") ||
    normalized.includes("error")
  ) {
    return "failed";
  }
  if (
    normalized.includes("complete") ||
    normalized.includes("success") ||
    normalized === "ok" ||
    normalized === "done" ||
    payload.success === true ||
    result?.success === true ||
    result?.ok === true
  ) {
    return "completed";
  }
  if (normalized === "") {
    if (payload.success === false || result?.success === false || result?.ok === false) {
      return "failed";
    }
    return "completed";
  }
  return "unknown";
}

export function settlementResult(
  childId: string,
  payload: Record<string, unknown>,
): WaitToolResult {
  const state = terminalStateOf(payload);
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
