/**
 * Per-session project gate.
 *
 * A dsh profile is loaded once per process and may serve sessions from several
 * working trees, so activation cannot be decided at load time. This module owns
 * the one fact every surface needs: whether a session's working tree contains a
 * Phronia project root (`.phronia` by default).
 *
 * `agent/pre-step` observes the live session cwd each turn. Surfaces that run
 * between turns (notably the managed shell environment) read the cached answer.
 * When a session has never been observed, a caller may supply the session
 * header's cwd once; without either, the answer is "not a Phronia session"
 * (fail closed, inert).
 */

import { findProjectRoot } from "./context-bridge.js";
import { asRecord, stringValue } from "./payload.js";

export interface SessionProjectGateOptions {
  projectMarkers: readonly string[];
  /** Retain at most this many session records; oldest observations drop first. */
  maxSessions?: number;
  /** Injectable resolver for tests; defaults to the real filesystem walk. */
  findRoot?: (cwd: string, markers: readonly string[]) => string | null;
}

export class SessionProjectGate {
  private readonly roots = new Map<string, string | null>();
  private readonly markers: readonly string[];
  private readonly maxSessions: number;
  private readonly findRoot: (
    cwd: string,
    markers: readonly string[],
  ) => string | null;

  constructor(options: SessionProjectGateOptions) {
    this.markers = options.projectMarkers;
    this.maxSessions = options.maxSessions ?? 4096;
    this.findRoot = options.findRoot ?? findProjectRoot;
  }

  /** Observe the current cwd for a session and cache the answer (null = no root). */
  observe(sessionId: string, cwd: string): string | null {
    const root = this.findRoot(cwd, this.markers);
    this.remember(sessionId, root);
    return root;
  }

  /** `undefined` means this gate has not observed the session yet. */
  rootFor(sessionId: string): string | null | undefined {
    return this.roots.get(sessionId);
  }

  /**
   * Cached observation wins. Otherwise `fallbackCwd` (the session header cwd,
   * which is creation-time metadata) is used once and cached. No cwd means the
   * session cannot be proven to be a Phronia session.
   */
  isPhroniaSession(
    sessionId: string,
    fallbackCwd?: string | null,
  ): boolean {
    const cached = this.roots.get(sessionId);
    if (cached !== undefined) return cached !== null;
    if (typeof fallbackCwd !== "string" || fallbackCwd.trim().length === 0) {
      return false;
    }
    return this.observe(sessionId, fallbackCwd) !== null;
  }

  clear(): void {
    this.roots.clear();
  }

  get size(): number {
    return this.roots.size;
  }

  private remember(sessionId: string, root: string | null): void {
    if (this.roots.has(sessionId)) this.roots.delete(sessionId);
    this.roots.set(sessionId, root);
    while (this.roots.size > this.maxSessions) {
      const oldest = this.roots.keys().next().value;
      if (oldest === undefined) break;
      this.roots.delete(oldest);
    }
  }
}

/** Session id from a `agent/pre-step`, tool execution, or command context. */
export function sessionIdOf(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  const agent = asRecord(record.agent);
  const session = asRecord(agent?.session) ?? asRecord(record.session);
  const header = asRecord(session?.header);
  return (
    stringValue(header?.id) ??
    stringValue(session?.id) ??
    stringValue(agent?.sessionId) ??
    stringValue(record.session_id) ??
    stringValue(record.sessionId) ??
    stringValue(record.sessionID)
  );
}

/**
 * Session cwd from a host value, without a `process.cwd()` fallback: a wrong
 * fallback would classify one session by another session's directory.
 */
export function cwdOf(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  const agent = asRecord(record.agent);
  const session = asRecord(agent?.session) ?? asRecord(record.session);
  const header = asRecord(session?.header);
  return (
    stringValue(record.cwd) ??
    stringValue(agent?.cwd) ??
    stringValue(session?.cwd) ??
    stringValue(header?.cwd)
  );
}

export interface DshWorkingDirectoryService {
  get?: (session: unknown) => unknown;
}

/**
 * Resolve a live session directory through the optional DSH
 * `workingDirectory` service. The old payload/header fallback stays for
 * v1/v2 hosts and for sessions whose projection is not yet available.
 */
export function liveCwdOf(host: unknown, value: unknown): string | null {
  const record = asRecord(host);
  const agent = asRecord(asRecord(value)?.agent);
  const session = asRecord(agent?.session) ?? asRecord(asRecord(value)?.session);
  if (record && session) {
    let service: unknown;
    try {
      service =
        typeof record.get === "function"
          ? record.get("workingDirectory")
          : record.workingDirectory;
    } catch {
      service = undefined;
    }
    const get = asRecord(service)?.get;
    if (typeof get === "function") {
      try {
        const directory = stringValue(get.call(service, session));
        if (directory !== null) return directory;
      } catch {
        // A disposed or not-yet-initialized service falls back to session data.
      }
    }
  }
  return cwdOf(value);
}
