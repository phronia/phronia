/**
 * Plugin-global settlement ledger.
 *
 * The native `subagent` tool returns only a display name, and the host
 * `subagents` service has no replayable settlement for a plain child. This
 * ledger subscribes once to the host `subagent/end` event and records every
 * direct child's terminal state, so a `phronia_wait` call made after the child
 * settled returns the real result instead of timing out.
 *
 * It stores ids, names, terminal states, an optional reason/report path, and a
 * timestamp — never prompt or task text. Names are parent-scoped; a name from
 * another parent session never matches.
 *
 * Host API note (dsh 0.2.2-rc.5): `subagent/end` carries the official
 * `SubagentRunEndInfo` shape `{ runId, provider, parentSessionId, id, local,
 * stopReason, lastAssistantMessage? }`. `id` is the child session id and
 * `stopReason` is one of `completed | aborted | error | max-tokens | refusal`.
 * The ledger is the replay authority; the host event itself is live-only.
 */

import { asRecord, stringValue } from "./payload.js";

export type SettlementState =
  | "completed"
  | "failed"
  | "aborted"
  | "refused"
  | "max-tokens"
  | "unknown";

export interface Settlement {
  childId: string;
  parentSessionId: string | null;
  name: string | null;
  state: SettlementState;
  reason?: string;
  reportPath?: string;
  /** ISO timestamp of the recorded settlement. */
  at: string;
}

export interface DispatchRecord {
  childId: string;
  parentSessionId: string | null;
  name: string | null;
  at: string;
}

export interface RecordDispatchInput {
  childId: string;
  parentSessionId?: string | null;
  name?: string | null;
}

const DEFAULT_MAX_ENTRIES = 512;

/**
 * Map one `subagent/end` (or a structural alias) to a terminal state.
 *
 * The official field is `stopReason`. Structural aliases are kept for hosts
 * that expose `reason`, `status`, `state`, or `outcome` instead. An unknown
 * reason is `unknown`, never `completed`.
 */
export function settlementStateOf(
  payload: Record<string, unknown>,
): SettlementState {
  const result = asRecord(payload.result) ?? asRecord(payload.output);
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
  if (
    result?.refusal === true ||
    result?.refused === true ||
    normalized.includes("refus")
  ) {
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
    if (
      payload.success === false ||
      result?.success === false ||
      result?.ok === false
    ) {
      return "failed";
    }
    return "completed";
  }
  return "unknown";
}

export class SettlementLedger {
  private readonly entries = new Map<string, Settlement>();
  private readonly dispatches = new Map<string, DispatchRecord>();
  /** Parent-scoped name -> child id. */
  private readonly byName = new Map<string, string>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  /**
   * Record a Phronia-owned dispatch immediately, before the child settles.
   * This makes the id/name mapping available to `phronia_wait` and supplies
   * the name when a later `subagent/end` payload has no name.
   */
  recordDispatch(input: RecordDispatchInput): DispatchRecord {
    const parentSessionId = input.parentSessionId ?? null;
    const name = stringValue(input.name) ?? null;
    const record: DispatchRecord = {
      childId: input.childId,
      parentSessionId,
      name,
      at: new Date().toISOString(),
    };
    this.dispatches.set(input.childId, record);
    if (name) {
      this.byName.set(nameKey(parentSessionId, name), input.childId);
    }
    // A settlement may already have arrived for a native child with this id;
    // fill in the dispatch facts without changing the terminal state.
    const existing = this.entries.get(input.childId);
    if (existing) {
      existing.parentSessionId ??= parentSessionId;
      existing.name ??= name;
    }
    this.prune();
    return record;
  }

  /**
   * Record a `subagent/end` settlement. Returns `null` for a payload without a
   * resolvable child id, so a malformed event is a no-op rather than a guess.
   */
  recordEnd(payload: unknown): Settlement | null {
    const record = asRecord(payload);
    if (!record) return null;
    const childId = childIdOf(record);
    if (!childId) return null;

    const dispatch = this.dispatches.get(childId) ?? null;
    const parentSessionId =
      parentSessionIdOf(record) ?? dispatch?.parentSessionId ?? null;
    const name = stringValue(record.name) ?? dispatch?.name ?? null;
    const state = settlementStateOf(record);
    const rawReason =
      stringValue(record.stopReason) ??
      stringValue(record.stop_reason) ??
      stringValue(record.reason) ??
      stringValue(record.status);
    const reason =
      state === "completed" ? undefined : rawReason ?? state;
    const reportPath =
      stringValue(record.reportPath) ??
      stringValue(record.report_path) ??
      undefined;

    const settlement: Settlement = {
      childId,
      parentSessionId,
      name,
      state,
      ...(reason ? { reason } : {}),
      ...(reportPath ? { reportPath } : {}),
      at: new Date().toISOString(),
    };
    this.entries.set(childId, settlement);
    if (name) {
      this.byName.set(nameKey(parentSessionId, name), childId);
    }
    this.prune();
    return settlement;
  }

  /** A recorded settlement for a child, parent-scoped when a parent is given. */
  getById(childId: string, parentSessionId?: string | null): Settlement | null {
    const settlement = this.entries.get(childId);
    if (!settlement) return null;
    if (parentSessionId && settlement.parentSessionId !== parentSessionId) {
      return null;
    }
    return settlement;
  }

  /** A recorded settlement for a parent-scoped name. */
  getByName(
    name: string,
    parentSessionId?: string | null,
  ): Settlement | null {
    if (parentSessionId) {
      const childId = this.byName.get(nameKey(parentSessionId, name));
      return childId ? this.getById(childId, parentSessionId) : null;
    }
    const matches = this.childIdsForName(name);
    if (matches.length !== 1) return null;
    return this.getById(matches[0], null);
  }

  /** The dispatch record for a child, if Phronia started it. */
  dispatchOf(childId: string): DispatchRecord | null {
    return this.dispatches.get(childId) ?? null;
  }

  /** The parent recorded for a child, from its settlement or dispatch. */
  parentOf(childId: string): string | null {
    return (
      this.entries.get(childId)?.parentSessionId ??
      this.dispatches.get(childId)?.parentSessionId ??
      null
    );
  }

  /** Whether this ledger knows the child at all (dispatch or settlement). */
  has(childId: string): boolean {
    return this.entries.has(childId) || this.dispatches.has(childId);
  }

  /** Resolve a parent-scoped name to a child id recorded by a dispatch. */
  dispatchIdByName(
    name: string,
    parentSessionId?: string | null,
  ): string | null {
    if (parentSessionId) {
      return this.byName.get(nameKey(parentSessionId, name)) ?? null;
    }
    const matches = this.childIdsForName(name);
    return matches.length === 1 ? matches[0] : null;
  }

  /** The parent that owns a name, or null when unknown. */
  parentOfName(name: string): string | null {
    for (const [key] of this.byName) {
      if (key.slice(key.indexOf("\u0000") + 1) !== name) continue;
      return key.slice(0, key.indexOf("\u0000")) || null;
    }
    for (const settlement of this.entries.values()) {
      if (settlement.name === name) return settlement.parentSessionId;
    }
    return null;
  }

  /** Visible entry count for bounded-memory tests. */
  size(): number {
    return this.entries.size;
  }

  /** Drop every dispatch and settlement record; used on plugin unload. */
  clear(): void {
    this.entries.clear();
    this.dispatches.clear();
    this.byName.clear();
  }

  private childIdsForName(name: string): string[] {
    const matches: string[] = [];
    for (const [key, childId] of this.byName) {
      if (key.slice(key.indexOf("\u0000") + 1) !== name) continue;
      if (!matches.includes(childId)) matches.push(childId);
    }
    for (const settlement of this.entries.values()) {
      if (settlement.name === name && !matches.includes(settlement.childId)) {
        matches.push(settlement.childId);
      }
    }
    return matches;
  }

  private prune(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    while (this.dispatches.size > this.maxEntries) {
      const oldest = this.dispatches.keys().next().value;
      if (oldest === undefined) break;
      const record = this.dispatches.get(oldest);
      this.dispatches.delete(oldest);
      if (record?.name) {
        this.byName.delete(nameKey(record.parentSessionId, record.name));
      }
    }
    // Settled entries also keep their name index; bound it with the entries.
    while (this.byName.size > this.maxEntries * 2) {
      const oldest = this.byName.keys().next().value;
      if (oldest === undefined) break;
      this.byName.delete(oldest);
    }
  }
}

function nameKey(parentSessionId: string | null, name: string): string {
  return `${parentSessionId ?? ""}\u0000${name}`;
}

function childIdOf(record: Record<string, unknown>): string | null {
  return (
    stringValue(record.id) ??
    stringValue(record.childId) ??
    stringValue(record.child_id) ??
    stringValue(record.subagentId) ??
    stringValue(record.subagent_id) ??
    stringValue(record.sessionId) ??
    stringValue(record.session_id)
  );
}

function parentSessionIdOf(record: Record<string, unknown>): string | null {
  return (
    stringValue(record.parentSessionId) ??
    stringValue(record.parent_session_id) ??
    stringValue(record.parentSession) ??
    stringValue(record.parent_session) ??
    null
  );
}

