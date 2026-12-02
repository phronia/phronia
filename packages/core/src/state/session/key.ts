/**
 * Session context-key resolution.
 *
 * Ported from `common/active_task.py`. A key names the per-window runtime file
 * that holds the active-task pointer; the resolution order is part of the
 * cross-session isolation contract and must not be reordered casually.
 */

import { createHash } from "node:crypto";
import {
  CONVERSATION_ENV_KEYS,
  DSH_PLUGIN_CONTEXT_ENV,
  DSH_SESSION_ENV,
  DSH_SHELL_ENV,
  SESSION_ENV_KEYS,
  TRANSCRIPT_ENV_KEYS,
  contextKeyPlatform,
  detectHostPlatform,
  envPlatformName,
  type PlatformEnvEntry,
} from "../platform/env-tables.js";

export type ContextKeySource =
  | "env"
  | "payload-session"
  | "payload-conversation"
  | "payload-transcript"
  | "platform-env"
  | "shell-ticket"
  | "none";

export interface ContextKeyResult {
  key: string | null;
  source: ContextKeySource;
  platform: string;
}

export interface ResolveContextKeyOptions {
  platform?: string | null;
  /** Host detected by the caller; falls back to env markers. */
  hostPlatform?: string | null;
  env?: Readonly<Record<string, string | undefined>>;
  allowEnvironmentContext?: boolean;
  /** Shell-ticket lookup, injected by the caller (needs repo root + argv). */
  shellTicket?: () => string | null;
}

export const SESSION_KEYS = ["session_id", "sessionId", "sessionID"] as const;
export const CONVERSATION_KEYS = [
  "conversation_id",
  "conversationId",
  "conversationID",
] as const;
export const TRANSCRIPT_KEYS = [
  "transcript_path",
  "transcriptPath",
  "transcript",
] as const;
export const NESTED_KEYS = [
  "input",
  "properties",
  "event",
  "hook_input",
  "hookInput",
] as const;

export function resolveContextKey(
  input: unknown,
  options: ResolveContextKeyOptions = {},
): ContextKeyResult {
  const env = options.env ?? process.env;
  const data = asObject(input);
  const detected = detectPlatform(data, options.platform ?? null);
  // A nested harness inherits its parent's session variables. When the caller
  // did not name a platform, trust the host marker so ZCode launched from an
  // OpenCode shell is not attributed to the OpenCode session.
  const host = options.hostPlatform ?? detectHostPlatform(env);
  const platform =
    detected === "session" && host
      ? sanitizeKey(envPlatformName(host) ?? host) || "session"
      : detected;

  // DSH precedence. A dsh shell launched from another host inherits that
  // host's identity (and possibly its PHRONIA_CONTEXT_ID), but dsh rebuilds
  // the complete DSH_* namespace for every managed shell. The plugin-managed
  // per-execution value wins first; the shell pair then outranks the generic
  // override so nested dsh work is never attributed to the outer session.
  const dshPluginOverride = stringValue(env[DSH_PLUGIN_CONTEXT_ENV]);
  if (dshPluginOverride) {
    return {
      key: sanitizeKey(dshPluginOverride) || hashValue(dshPluginOverride),
      source: "env",
      platform,
    };
  }
  if (stringValue(env[DSH_SHELL_ENV]) === "1") {
    const dshSession = stringValue(env[DSH_SESSION_ENV]);
    if (dshSession) {
      return {
        key: contextKey("dsh", "session", dshSession),
        source: "platform-env",
        platform,
      };
    }
  }

  const override = stringValue(env.PHRONIA_CONTEXT_ID ?? env.TRELLIS_CONTEXT_ID);
  if (override) {
    return { key: sanitizeKey(override) || hashValue(override), source: "env", platform };
  }

  if (data) {
    const sessionId = lookupString(data, SESSION_KEYS);
    if (sessionId) {
      return {
        key: contextKey(platform, "session", sessionId),
        source: "payload-session",
        platform,
      };
    }
    const conversationId = lookupString(data, CONVERSATION_KEYS);
    if (conversationId) {
      return {
        key: contextKey(platform, "conversation", conversationId),
        source: "payload-conversation",
        platform,
      };
    }
    const transcript = lookupString(data, TRANSCRIPT_KEYS);
    if (transcript) {
      return {
        key: contextKey(platform, "transcript", transcript),
        source: "payload-transcript",
        platform,
      };
    }
  }

  if (options.allowEnvironmentContext !== false) {
    const fromEnv = lookupEnvContextKey(platform, env);
    if (fromEnv) {
      return { key: fromEnv, source: "platform-env", platform };
    }
    const fromTicket = options.shellTicket?.() ?? null;
    if (fromTicket) {
      return { key: fromTicket, source: "shell-ticket", platform };
    }
  }

  return { key: null, source: "none", platform };
}

export function detectPlatform(
  input: Record<string, unknown> | null,
  platformHint?: string | null,
): string {
  if (platformHint) {
    const normalized = envPlatformName(platformHint) ?? platformHint;
    return sanitizeKey(normalized) || "session";
  }
  if (input) {
    for (const key of ["_phronia_platform", "phronia_platform", "platform", "source"]) {
      const value = stringValue(input[key]);
      if (value) {
        return sanitizeKey(value) || "session";
      }
    }
    if (stringValue(input.cursor_version)) {
      return "cursor";
    }
  }
  return "session";
}

export function contextKey(platformName: string, kind: string, value: string): string {
  const platform = contextKeyPlatform(platformName);
  if (kind === "transcript") {
    return `${platform}_transcript_${hashValue(value)}`;
  }
  const safe = sanitizeKey(value);
  return safe ? `${platform}_${safe}` : `${platform}_${hashValue(value)}`;
}

export function sanitizeKey(raw: string): string {
  const safe = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "");
  return safe.slice(0, 160);
}

export function hashValue(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 24);
}

export function lookupString(
  data: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = stringValue(data[key]);
    if (value) {
      return value;
    }
  }
  for (const nestedKey of NESTED_KEYS) {
    const nested = asObject(data[nestedKey]);
    if (!nested) {
      continue;
    }
    const value = lookupString(nested, keys);
    if (value) {
      return value;
    }
  }
  return null;
}

function lookupEnvContextKey(
  platformName: string,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const platform = envPlatformName(platformName);
  const tables: [readonly PlatformEnvEntry[], string][] = [
    [SESSION_ENV_KEYS, "session"],
    [CONVERSATION_ENV_KEYS, "conversation"],
    [TRANSCRIPT_ENV_KEYS, "transcript"],
  ];
  for (const [table, kind] of tables) {
    for (const entry of iterEnvKeys(table, platform)) {
      for (const key of entry.keys) {
        const value = stringValue(env[key]);
        if (value) {
          return contextKey(entry.platform, kind, value);
        }
      }
    }
  }
  return null;
}

function iterEnvKeys(
  table: readonly PlatformEnvEntry[],
  platformName: string | null,
): readonly PlatformEnvEntry[] {
  if (!platformName) {
    return table;
  }
  return table.filter((entry) => entry.platform === platformName);
}

export function stringValue(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
