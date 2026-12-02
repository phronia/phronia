/**
 * Shell identity.
 *
 * dsh rebuilds its managed-shell environment per execution, so a plugin can
 * contribute a trusted per-execution context key. Core resolves
 * `DSH_PHRONIA_CONTEXT_ID` before `PHRONIA_CONTEXT_ID`, so this value wins
 * over an inherited outer-session override without a shell ticket.
 */

import { createHash } from "node:crypto";

export type DisposableLike =
  | (() => void)
  | { dispose?: () => void }
  | undefined;

export interface DshShellEnvVariable {
  description?: string;
}

export interface DshShellEnvSpec {
  name: string;
  variables: Record<string, DshShellEnvVariable>;
  resolve: (execution: unknown) => Record<string, string>;
}

export interface DshShellEnvHost {
  register?: (spec: DshShellEnvSpec) => DisposableLike;
}

export interface DshShellEnvContext {
  shellEnv?: DshShellEnvHost;
}

export const DSH_CONTEXT_ENV = "DSH_PHRONIA_CONTEXT_ID";
const MAX_KEY_LENGTH = 120;

/**
 * Sanitize a native session id into a stable context key.
 *
 * Long or empty-safe values are hashed so the key never exceeds a reasonable
 * environment-size budget and never changes shape across hosts.
 */
export function resolveContextId(
  sessionId: string | null | undefined,
): string | null {
  if (typeof sessionId !== "string") return null;
  const raw = sessionId.trim();
  if (raw.length === 0) return null;
  const sanitized = raw
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "");
  if (sanitized.length === 0) {
    return `dsh_${hashId(raw)}`;
  }
  if (sanitized.length > MAX_KEY_LENGTH) {
    return `dsh_${hashId(raw)}`;
  }
  return `dsh_${sanitized}`;
}

export function extractSessionId(execution: unknown): string | null {
  const record = asRecord(execution);
  if (!record) return null;
  const agent = asRecord(record.agent);
  const session =
    asRecord(agent?.session) ?? asRecord(record.session);
  const header = asRecord(session?.header);
  return (
    stringValue(header?.id) ??
    stringValue(session?.id) ??
    stringValue(agent?.sessionId) ??
    null
  );
}

/**
 * Register the managed shell environment contribution. Returns the host's
 * disposer when it supplies one; callers should unwind it on unload.
 */
export function registerSessionEnv(ctx: DshShellEnvContext): DisposableLike {
  const register = ctx.shellEnv?.register;
  if (typeof register !== "function") return undefined;
  return register({
    name: "phronia-dsh-session",
    variables: {
      [DSH_CONTEXT_ENV]: {
        description:
          "Phronia per-execution context key resolved from the dsh session id",
      },
    },
    resolve(execution: unknown): Record<string, string> {
      const key = resolveContextId(extractSessionId(execution));
      return key ? { [DSH_CONTEXT_ENV]: key } : {};
    },
  });
}

function hashId(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 24);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
