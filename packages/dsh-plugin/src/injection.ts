/**
 * Dispatch plan cache.
 *
 * `tools/pre-execute` is admission-only in dsh: it returns `allow` / `deny` /
 * `cancel` / `ask` and cannot attach context. The plugin therefore evaluates
 * the `subagent-spawn` plan there for policy and caches the result. The child's
 * own `agent/pre-step` is the primary push path and reuses the cached plan (or
 * evaluates it itself when the dispatch hook did not run), so the bridge is not
 * called twice for one dispatch.
 *
 * The cache is keyed by role + task; the child prompt already carries both.
 */

import type { DshHandshakeCapabilities } from "./handshake.js";
import {
  digestContextResponse,
  markerFor,
  type DshContextResponse,
} from "./messages.js";

export const DSH_HOST_CAPABILITY_BLOCK_ID = "dsh-host-capabilities";
const MAX_DISPATCH_RECORDS = 256;

export interface DispatchRecord {
  role: string;
  taskRef: string | null;
  response: DshContextResponse;
  digest: string;
  marker: string;
}

export class DispatchInjections {
  private readonly records = new Map<string, DispatchRecord>();
  private readonly order: string[] = [];

  record(
    role: string,
    taskRef: string | null,
    response: DshContextResponse,
  ): DispatchRecord {
    const key = dispatchInjectionKey(role, taskRef);
    const digest = digestContextResponse(response);
    const record: DispatchRecord = {
      role,
      taskRef,
      response,
      digest,
      marker: markerFor(digest),
    };
    if (!this.records.has(key)) this.order.push(key);
    this.records.set(key, record);
    while (this.order.length > MAX_DISPATCH_RECORDS) {
      const oldest = this.order.shift();
      if (oldest !== undefined) this.records.delete(oldest);
    }
    return record;
  }

  get(role: string, taskRef: string | null): DispatchRecord | null {
    return this.records.get(dispatchInjectionKey(role, taskRef)) ?? null;
  }

  has(role: string, taskRef: string | null): boolean {
    return this.records.has(dispatchInjectionKey(role, taskRef));
  }

  clear(): void {
    this.records.clear();
    this.order.length = 0;
  }
}

export function dispatchInjectionKey(
  role: string,
  taskRef: string | null,
): string {
  return `${role}\u0000${taskRef ?? ""}`;
}

/**
 * One concrete capability line added to the main session's injected context.
 * The workflow reads these flags instead of guessing about the host profile.
 */
export function hostCapabilityLine(
  capabilities: DshHandshakeCapabilities,
): string {
  return [
    "Phronia dsh host:",
    `phronia_dispatch=${capabilities.dispatch ? "yes" : "no"};`,
    `phronia_wait=${capabilities.wait ? "yes" : "no"};`,
    `subagent_background=${capabilities.subagentBackground}`,
  ].join(" ");
}

/**
 * Append the capability line as a final block. The digest includes it, so a
 * change in registration re-injects exactly once.
 */
export function withHostCapabilityLine(
  response: DshContextResponse,
  capabilities: DshHandshakeCapabilities,
): DshContextResponse {
  return {
    ...response,
    blocks: [
      ...response.blocks,
      {
        id: DSH_HOST_CAPABILITY_BLOCK_ID,
        text: hostCapabilityLine(capabilities),
        priority: 0,
      },
    ],
  };
}
