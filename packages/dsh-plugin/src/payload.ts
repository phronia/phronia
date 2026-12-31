/**
 * Defensive readers for dsh payloads.
 *
 * The plugin targets a developer-preview host, so every payload shape is read
 * structurally: several known field names are tried and an unknown shape is a
 * no-op, never a guess. These helpers are shared by the main-session injection
 * path, the dispatch path, the child fallback, and the wait tool.
 */

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return asRecord(value) !== null;
}

export function stringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function sessionIdFromPayload(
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

export function parentSessionIdFromPayload(
  payload: Record<string, unknown>,
): string | null {
  const agent = asRecord(payload.agent);
  const session = asRecord(agent?.session);
  const header = asRecord(session?.header);
  const parent = asRecord(payload.parent);
  const parentSession = asRecord(parent?.session);
  const parentHeader = asRecord(parentSession?.header);
  return (
    stringValue(payload.parentSessionId) ??
    stringValue(payload.parent_session_id) ??
    stringValue(payload.parent_session) ??
    stringValue(agent?.parentSessionId) ??
    stringValue(session?.parentSessionId) ??
    stringValue(header?.parentSessionId) ??
    stringValue(header?.parentSession) ??
    stringValue(parentHeader?.id) ??
    stringValue(parentSession?.id) ??
    stringValue(parent?.id)
  );
}

export function cwdFromPayload(payload: Record<string, unknown>): string {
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

export function signalFromPayload(
  payload: Record<string, unknown>,
): AbortSignal | undefined {
  return isAbortSignal(payload.signal) ? payload.signal : undefined;
}

export function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { aborted?: unknown }).aborted === "boolean" &&
    typeof (value as { addEventListener?: unknown }).addEventListener ===
      "function"
  );
}

export function isSubagentPayload(payload: Record<string, unknown>): boolean {
  const agent = asRecord(payload.agent);
  const header = asRecord(asRecord(agent?.session)?.header);
  // DSH 0.4 classifies a child by the immutable session origin. A side or
  // rewind child also carries parentSession and must stay on the main path.
  const origin = stringValue(header?.origin);
  if (origin !== null) return origin === "subagent";
  const kind = stringValue(agent?.type) ?? stringValue(agent?.kind);
  const parentSessionId = parentSessionIdFromPayload(payload);
  const parent = stringValue(agent?.parent) ?? asRecord(payload.parent);
  return (
    kind === "subagent" ||
    kind === "child" ||
    parentSessionId !== null ||
    parent !== null
  );
}

/** The tool name from a `tools/pre-execute` waterfall payload. */
export function toolNameFromPayload(
  payload: Record<string, unknown>,
): string | null {
  const tool = payload.tool;
  const direct =
    stringValue(tool) ??
    stringValue(payload.toolName) ??
    stringValue(payload.tool_name) ??
    stringValue(payload.name);
  if (direct) return direct.toLowerCase();
  const record = asRecord(tool);
  const nested =
    stringValue(record?.name) ??
    stringValue(record?.id) ??
    stringValue(record?.toolName);
  return nested ? nested.toLowerCase() : null;
}

/** Tool arguments from a `tools/pre-execute` waterfall payload. */
export function argsFromPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> | null {
  const candidates =
    payload.args ??
    payload.arguments ??
    payload.input ??
    asRecord(payload.tool)?.args ??
    asRecord(payload.tool)?.input;
  return asRecord(candidates);
}
