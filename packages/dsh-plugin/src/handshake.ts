/**
 * Runtime evidence handshake.
 *
 * The plugin writes `.phronia/.runtime/harness/dsh.plugin.json` on the first
 * successful context call and whenever its capability set changes. The record
 * contains ids, versions, event names, and a timestamp — never prompt or task
 * text.
 *
 * Writes are temp-in-same-dir + rename so a crash cannot leave a partial JSON
 * file that `doctor` would misread.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  CONTEXT_SCHEMA_VERSION,
  DSH_PLATFORM_ID,
  HOST_EVIDENCE_SCHEMA_VERSION,
  PLUGIN_API_VERSION,
  PLUGIN_ID,
  pluginVersion,
} from "./compat.js";

export interface DshHandshakeCapabilities {
  sessionStart: boolean;
  workflowState: boolean;
  subagentContext: boolean;
  dispatchAdmission: "block" | "ask" | "inject";
  shellIdentity: boolean;
  /** `phronia_dispatch` is registered and the host exposes a public start API. */
  dispatch: boolean;
  wait: boolean;
  commands: boolean;
  subagentBackground: "supported" | "foreground-only" | "unknown";
}

export interface DshHandshakeMeta {
  harnessVersion: string | null;
  adapterId: string | null;
  events: string[];
  capabilities: DshHandshakeCapabilities;
}

export interface DshHandshakeInput {
  projectRoot: string;
  harnessVersion: string | null;
  adapterId: string | null;
  events: readonly string[];
  capabilities: DshHandshakeCapabilities;
}

export interface DshHandshakeFile {
  schemaVersion: typeof HOST_EVIDENCE_SCHEMA_VERSION;
  platform: typeof DSH_PLATFORM_ID;
  adapterId: string;
  harnessVersion: string | null;
  projectRoot: string;
  plugin: {
    id: string;
    version: string;
    apiVersion: string;
    contextSchemaVersion: typeof CONTEXT_SCHEMA_VERSION;
  };
  events: string[];
  capabilities: DshHandshakeCapabilities;
  at: string;
}

export interface DshHandshakeWriteResult {
  written: boolean;
  path: string;
  error?: string;
}

export const DSH_HANDSHAKE_FILENAME = "dsh.plugin.json";

export function hostEvidencePath(projectRoot: string): string {
  return path.join(
    projectRoot,
    ".phronia",
    ".runtime",
    "harness",
    DSH_HANDSHAKE_FILENAME,
  );
}

/**
 * Write the evidence record only inside an existing `.phronia` root. A
 * non-project directory is a no-op, not an error: the plugin still works and
 * `doctor` reports the plugin as absent.
 */
export function writePluginHandshake(
  input: DshHandshakeInput,
): DshHandshakeWriteResult {
  const target = hostEvidencePath(input.projectRoot);
  if (!fs.existsSync(path.join(input.projectRoot, ".phronia"))) {
    return { written: false, path: target };
  }
  const content = `${JSON.stringify(buildHandshake(input, new Date()), null, 2)}\n`;
  try {
    if (fs.existsSync(target)) {
      const existing = readExisting(target);
      if (existing && sameFacts(existing, input)) {
        return { written: false, path: target };
      }
    }
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    const temp = path.join(
      dir,
      `.${DSH_HANDSHAKE_FILENAME}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      fs.writeFileSync(temp, content, "utf8");
      fs.renameSync(temp, target);
    } catch (error) {
      try {
        fs.unlinkSync(temp);
      } catch {
        // Temp cleanup is best-effort; the rename never truncated the target.
      }
      throw error;
    }
    return { written: true, path: target };
  } catch (error) {
    return {
      written: false,
      path: target,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Write evidence from the plugin's current capability record. */
export function writeHandshakeFromMeta(
  projectRoot: string,
  meta: DshHandshakeMeta,
): DshHandshakeWriteResult {
  return writePluginHandshake({
    projectRoot,
    harnessVersion: meta.harnessVersion,
    adapterId: meta.adapterId,
    events: meta.events,
    capabilities: meta.capabilities,
  });
}

export function buildHandshake(
  input: DshHandshakeInput,
  now: Date,
): DshHandshakeFile {
  return {
    schemaVersion: HOST_EVIDENCE_SCHEMA_VERSION,
    platform: DSH_PLATFORM_ID,
    adapterId: input.adapterId ?? "dsh@unknown",
    harnessVersion: input.harnessVersion,
    projectRoot: input.projectRoot,
    plugin: {
      id: PLUGIN_ID,
      version: pluginVersion(),
      apiVersion: PLUGIN_API_VERSION,
      contextSchemaVersion: CONTEXT_SCHEMA_VERSION,
    },
    events: [...new Set(input.events)].sort(),
    capabilities: input.capabilities,
    at: now.toISOString(),
  };
}

function readExisting(target: string): DshHandshakeFile | null {
  try {
    const raw = JSON.parse(fs.readFileSync(target, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return null;
    }
    return raw as DshHandshakeFile;
  } catch {
    return null;
  }
}

/**
 * Compare the facts that define capability. The timestamp alone must not cause
 * a rewrite: the handshake is evidence of a capability set, not a heartbeat.
 */
function sameFacts(existing: DshHandshakeFile, input: DshHandshakeInput): boolean {
  const events = [...new Set(input.events)].sort();
  return (
    existing.schemaVersion === HOST_EVIDENCE_SCHEMA_VERSION &&
    existing.platform === DSH_PLATFORM_ID &&
    existing.adapterId === (input.adapterId ?? "dsh@unknown") &&
    existing.harnessVersion === input.harnessVersion &&
    existing.projectRoot === input.projectRoot &&
    existing.plugin?.id === PLUGIN_ID &&
    existing.plugin?.version === pluginVersion() &&
    existing.plugin?.apiVersion === PLUGIN_API_VERSION &&
    existing.plugin?.contextSchemaVersion === CONTEXT_SCHEMA_VERSION &&
    JSON.stringify(existing.events) === JSON.stringify(events) &&
    JSON.stringify(existing.capabilities) === JSON.stringify(input.capabilities)
  );
}
