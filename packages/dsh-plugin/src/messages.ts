/**
 * Context rendering, digesting, and step-message insertion.
 *
 * The plugin renders the core plan's blocks; it does not decide what the
 * blocks say. A stable digest over the ordered block texts plus session/task
 * facts is the dedupe key, so an unchanged turn skips re-injection and a
 * changed task or status lands exactly once.
 */

import { createHash, randomUUID } from "node:crypto";

export interface DshContextBlock {
  id?: string;
  text: string;
  priority?: number;
}

export type DshContextMutation =
  | { op: "deny"; code?: string; reason: string; next?: readonly string[] }
  | { op: "set-prompt"; value: string; marker?: string }
  | { op: "prepend-prompt"; value: string; marker?: string }
  | { op: "set-env"; name: string; value: string };

export interface DshContextResponse {
  schemaVersion: number;
  blocks: readonly DshContextBlock[];
  mutations?: readonly DshContextMutation[];
  session?: {
    key?: string | null;
    task?: string | null;
    taskStale?: boolean;
  } | null;
  degraded?: boolean;
  diagnostics?: readonly unknown[];
}

export interface DshMessage {
  id?: string;
  role?: string;
  content?: unknown;
  source?: unknown;
  [key: string]: unknown;
}

export interface DshInbox {
  prepend?: (message: DshMessage) => void;
  replace?: (
    match: (message: DshMessage) => boolean,
    message: DshMessage,
  ) => void;
}

export interface DshStepPayload {
  messages?: unknown[];
  inbox?: DshInbox;
  [key: string]: unknown;
}

export interface RenderedContext {
  /** Visible text after truncation, before the wrapper. */
  text: string;
  digest: string;
  marker: string;
  /** Full `<system-reminder>` message body, or "" when there is no content. */
  rendered: string;
}

export const PHONIA_MESSAGE_MARKER = 'source="phronia"';
const TRUNCATION_NOTICE = "\n\n[phronia: context truncated]";

export function digestContextResponse(response: DshContextResponse): string {
  const mutationTexts = (response.mutations ?? [])
    .filter(
      (mutation) =>
        mutation.op === "set-prompt" || mutation.op === "prepend-prompt",
    )
    .map((mutation) => `${mutation.op}:${mutation.value}`);
  const parts = [
    `schema:${response.schemaVersion}`,
    `task:${response.session?.task ?? ""}`,
    `key:${response.session?.key ?? ""}`,
    `stale:${response.session?.taskStale === true ? "1" : "0"}`,
    `degraded:${response.degraded === true ? "1" : "0"}`,
    ...response.blocks.map((block) => block.text),
    ...mutationTexts,
  ];
  return createHash("sha256")
    .update(parts.join("\u0000"), "utf8")
    .digest("hex")
    .slice(0, 16);
}

export function renderContextResponse(
  response: DshContextResponse,
  maxBytes: number,
): RenderedContext {
  const digest = digestContextResponse(response);
  const raw = contextTexts(response).join("\n\n");
  const text = truncateUtf8(raw, maxBytes);
  if (text.length === 0) {
    return { text: "", digest, marker: "", rendered: "" };
  }
  const marker = markerFor(digest);
  const safe = text.replace(/<\/system-reminder>/gi, "&lt;/system-reminder&gt;");
  const rendered = [
    `<system-reminder source="phronia" digest="${digest}">`,
    marker,
    safe,
    "</system-reminder>",
  ].join("\n");
  return { text, digest, marker, rendered };
}

/**
 * Visible context text for a plan.
 *
 * dsh cannot rewrite tool arguments, so a `set-prompt` / `prepend-prompt`
 * mutation is downgraded to context. Including those values here means the
 * child's first `agent/pre-step` injects the same text without duplicating the
 * mapping.
 */
export function contextTexts(response: DshContextResponse): string[] {
  const texts = response.blocks
    .map((block) => block.text)
    .filter((text) => text.trim().length > 0);
  for (const mutation of response.mutations ?? []) {
    if (
      (mutation.op === "set-prompt" || mutation.op === "prepend-prompt") &&
      typeof mutation.value === "string" &&
      mutation.value.trim().length > 0
    ) {
      texts.push(mutation.value);
    }
  }
  return texts;
}

export function markerFor(digest: string): string {
  return `<!-- phronia-dsh:${digest} -->`;
}

export function isPhroniaMessage(message: unknown): boolean {
  const text = messageText(message);
  return (
    text !== null &&
    (text.includes(PHONIA_MESSAGE_MARKER) || text.includes("<!-- phronia-dsh:"))
  );
}

export function stripPhroniaMessages(messages: readonly unknown[]): unknown[] {
  return messages.filter((message) => !isPhroniaMessage(message));
}

/**
 * True when any message already carries a Phronia marker or source attribute.
 * The child-side fallback uses this to avoid injecting a second copy after a
 * dispatch attached the same digest.
 */
export function hasPhroniaMarker(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  return messages.some((message) => isPhroniaMessage(message));
}

/** True when a specific Phronia marker/digest is already present. */
export function hasMarker(messages: unknown, marker: string): boolean {
  if (!Array.isArray(messages) || marker.length === 0) return false;
  return messages.some((message) => {
    const text = messageText(message);
    return text?.includes(marker) ?? false;
  });
}

/**
 * Insert one rendered breadcrumb into the step payload.
 *
 * - Step 1 (or a compaction re-inject) prefers the host inbox prepend API;
 *   otherwise it is unshifted onto `messages`.
 * - Later steps replace a prior breadcrumb (inbox) or strip + append to
 *   `messages`, so only one breadcrumb is visible per turn.
 */
export function applyPhroniaMessage(
  payload: DshStepPayload,
  rendered: string,
  options: { first: boolean },
): "inbox" | "messages" | "none" {
  if (rendered.length === 0) return "none";
  const message: DshMessage = { role: "user", content: rendered };
  const inbox = payload.inbox;
  if (options.first && typeof inbox?.prepend === "function") {
    inbox.prepend(message);
    return "inbox";
  }
  if (!options.first && typeof inbox?.replace === "function") {
    inbox.replace(isPhroniaMessage, message);
    return "inbox";
  }
  if (!Array.isArray(payload.messages)) return "none";
  const cleaned = stripPhroniaMessages(payload.messages);
  if (options.first) {
    cleaned.unshift(message);
  } else {
    cleaned.push(message);
  }
  payload.messages = cleaned;
  return "messages";
}

/**
 * Build the identified user message dsh expects in a `PreStepDecision`.
 * `content` is a ContentBlock array and `source` carries the host-visible
 * marker the transcript and the E2E harness look for.
 */
export function phroniaMessage(rendered: string): DshMessage {
  return {
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text: rendered }],
    source: { kind: "phronia", form: "breadcrumb" },
  };
}

/**
 * Inject the rendered context into a `PreStepDecision`.
 *
 * The `agent/pre-step` waterfall delivers model-visible input through the
 * decision's `messages`; mutating the event payload has no effect. `first`
 * prepends for session start/compaction, later steps append after stripping any
 * prior Phronia message so only one breadcrumb is visible.
 */
export function injectPhroniaDecision(
  decision: unknown,
  rendered: string,
  options: { first: boolean },
): unknown {
  if (rendered.length === 0) return decision;
  const record = asRecord(decision);
  if (!record) return decision;
  if (record.kind !== "enter" || !Array.isArray(record.messages)) {
    return decision;
  }
  const cleaned = stripPhroniaMessages(record.messages);
  const message = phroniaMessage(rendered);
  const messages = options.first
    ? [message, ...cleaned]
    : [...cleaned, message];
  return { ...record, messages };
}

export function latestUserText(messages: unknown): string | null {
  if (!Array.isArray(messages)) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const record = asRecord(message);
    if (record?.role !== "user") continue;
    const text = messageText(record);
    if (text !== null) return text;
  }
  return null;
}

export function messageText(message: unknown): string | null {
  const record = asRecord(message);
  const content = record?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      const item = asRecord(part);
      if (typeof item?.text === "string") {
        parts.push(item.text);
      }
    }
    return parts.length > 0 ? parts.join("\n") : null;
  }
  const nested = asRecord(content);
  return typeof nested?.text === "string" ? nested.text : null;
}

export function promptHasSkipKeyword(
  prompt: string | null | undefined,
  keyword: string | null | undefined,
): boolean {
  if (typeof prompt !== "string" || typeof keyword !== "string") return false;
  const trimmed = keyword.trim();
  if (trimmed.length === 0) return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "i").test(prompt);
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const noticeBytes = Buffer.byteLength(TRUNCATION_NOTICE, "utf8");
  const budget = Math.max(0, maxBytes - noticeBytes);
  let result = "";
  for (const character of text) {
    if (Buffer.byteLength(result + character, "utf8") > budget) break;
    result += character;
  }
  return `${result}${TRUNCATION_NOTICE}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
