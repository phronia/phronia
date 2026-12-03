/**
 * Runtime host-plugin evidence.
 *
 * The static capability matrix is the fail-closed baseline. A profile-scoped
 * host plugin may prove additional capability at runtime by writing a typed
 * evidence record. This module only reads that record; the plugin owns the
 * writer and must record ids, versions, event names, and timestamps — never
 * prompt or task text.
 *
 * The evidence file is intentionally separate from the adapter handshake
 * (`<platform>.json`): the handshake records that a shim was invoked, while
 * this record names what the installed plugin actually supports.
 */

import fs from "node:fs";
import path from "node:path";
import { LAYOUT } from "../layout/index.js";
import type { PlatformId } from "./ids.js";

export const HOST_EVIDENCE_SCHEMA_VERSION = 1 as const;
/** Context contract version the evidence was written against. */
export const HOST_EVIDENCE_CONTEXT_SCHEMA_VERSION = 1 as const;

/**
 * Evidence older than this is reported as stale by `doctor`. The value is a
 * reporting threshold, not an invalidation rule: the record still proves what
 * the plugin supported when it last ran.
 */
export const HOST_EVIDENCE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export type DispatchAdmission = "block" | "ask" | "inject";
export type SubagentBackground = "supported" | "foreground-only" | "unknown";

export interface RuntimeHostEvidenceCapabilities {
  sessionStart?: boolean;
  workflowState?: boolean;
  subagentContext?: boolean;
  dispatchAdmission?: DispatchAdmission;
  shellIdentity?: boolean;
  /** `phronia_dispatch` is registered and returns a stable child id handle. */
  dispatch?: boolean;
  wait?: boolean;
  commands?: boolean;
  subagentBackground?: SubagentBackground;
}

export interface RuntimeHostEvidencePlugin {
  id: string;
  version: string;
  apiVersion: string;
  contextSchemaVersion: number;
}

export interface RuntimeHostEvidence {
  schemaVersion: typeof HOST_EVIDENCE_SCHEMA_VERSION;
  platform: PlatformId;
  adapterId: string;
  harnessVersion: string | null;
  projectRoot: string;
  plugin: RuntimeHostEvidencePlugin;
  events: readonly string[];
  capabilities: RuntimeHostEvidenceCapabilities;
  at: string;
}

export function hostEvidencePath(root: string, platform: PlatformId): string {
  return path.join(root, LAYOUT.paths.handshakes, `${platform}.plugin.json`);
}

/**
 * Read and validate the host-plugin evidence for one platform.
 *
 * Any structural mismatch returns `null`, which callers must treat as
 * "plugin absent/not proven" — never as "assume it works". A record with a
 * known schema but a different adapter/context-schema is returned intact so
 * `doctor` can report schema drift instead of silently discarding it.
 */
export function readHostEvidence(
  root: string,
  platform: PlatformId,
): RuntimeHostEvidence | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(hostEvidencePath(root, platform), "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  if (raw.schemaVersion !== HOST_EVIDENCE_SCHEMA_VERSION) return null;
  if (typeof raw.platform !== "string" || raw.platform !== platform) return null;
  if (typeof raw.adapterId !== "string") return null;
  if (typeof raw.projectRoot !== "string") return null;
  if (typeof raw.at !== "string") return null;
  if (!isRecord(raw.plugin)) return null;
  const plugin = raw.plugin;
  if (
    typeof plugin.id !== "string" ||
    typeof plugin.version !== "string" ||
    typeof plugin.apiVersion !== "string" ||
    typeof plugin.contextSchemaVersion !== "number"
  ) {
    return null;
  }
  const events = Array.isArray(raw.events)
    ? raw.events.filter((entry): entry is string => typeof entry === "string")
    : null;
  if (events === null) return null;
  const capabilities = isRecord(raw.capabilities)
    ? (raw.capabilities as RuntimeHostEvidenceCapabilities)
    : {};
  const harnessVersion =
    typeof raw.harnessVersion === "string" ? raw.harnessVersion : null;

  return {
    schemaVersion: HOST_EVIDENCE_SCHEMA_VERSION,
    platform,
    adapterId: raw.adapterId,
    harnessVersion,
    projectRoot: raw.projectRoot,
    plugin: {
      id: plugin.id,
      version: plugin.version,
      apiVersion: plugin.apiVersion,
      contextSchemaVersion: plugin.contextSchemaVersion,
    },
    events,
    capabilities,
    at: raw.at,
  };
}

export function hostEvidenceAgeMs(
  evidence: RuntimeHostEvidence | null,
  now = Date.now(),
): number | null {
  if (!evidence?.at) return null;
  const at = Date.parse(evidence.at);
  return Number.isFinite(at) ? Math.max(0, now - at) : null;
}

export function isHostEvidenceStale(
  ageMs: number | null,
  staleAfterMs = HOST_EVIDENCE_STALE_MS,
): boolean {
  return ageMs !== null && ageMs > staleAfterMs;
}

/** True when the evidence uses the context contract this core understands. */
export function hostEvidenceContextCompatible(
  evidence: RuntimeHostEvidence | null,
): boolean {
  return (
    evidence !== null &&
    evidence.plugin.contextSchemaVersion === HOST_EVIDENCE_CONTEXT_SCHEMA_VERSION
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
