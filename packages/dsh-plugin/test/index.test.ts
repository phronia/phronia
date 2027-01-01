import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../src/config.js";
import type { ContextBridgeResult, ContextBridgeOptions } from "../src/context-bridge.js";
import type { DshHandshakeCapabilities } from "../src/handshake.js";
import { hostEvidencePath } from "../src/handshake.js";
import {
  apply,
  createPreStepHandler,
  inject,
  type DshPluginContext,
  type DshPreStepHandler,
} from "../src/index.js";
import type { DshShellEnvSpec } from "../src/session-env.js";
import type { DshCommandDefinition } from "../src/commands.js";
import { DispatchInjections } from "../src/injection.js";
import { createDispatchHandler } from "../src/subagent.js";
import type { DshToolDefinition } from "../src/tools.js";

describe("plugin manifest", () => {
  it("declares every host service the plugin reads", () => {
    expect(inject).toEqual([
      "commands",
      "shellEnv",
      "subagents",
      "tools",
      "sessionProjections",
    ]);
  });
});

const capabilities: DshHandshakeCapabilities = {
  sessionStart: true,
  workflowState: true,
  subagentContext: false,
  dispatchAdmission: "inject",
  shellIdentity: true,
  dispatch: false,
  wait: false,
  commands: false,
  subagentBackground: "unknown",
};

const handshake = {
  harnessVersion: "0.2.2",
  adapterId: "dsh@v2",
  events: ["agent/pre-step", "shell/env"],
  capabilities,
};

function bridgeResponse(text: string): ContextBridgeResult {
  return {
    ok: true,
    response: {
      schemaVersion: 1,
      blocks: [{ id: "breadcrumb", text, priority: 0 }],
      session: { key: "dsh_s1", task: null, taskStale: false },
      degraded: false,
      diagnostics: [],
    },
  };
}

interface FakeContext {
  ctx: DshPluginContext;
  handlers: Map<string, DshPreStepHandler>;
  shellSpecs: DshShellEnvSpec[];
  disposers: ReturnType<typeof vi.fn>[];
  disposeCallbacks: (() => void)[];
  logger: { warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn> };
}

function fakeContext(overrides: Partial<DshPluginContext> = {}): FakeContext {
  const handlers = new Map<string, DshPreStepHandler>();
  const shellSpecs: DshShellEnvSpec[] = [];
  const disposers: ReturnType<typeof vi.fn>[] = [];
  const disposeCallbacks: (() => void)[] = [];
  const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const ctx: DshPluginContext = {
    on(event, handler) {
      handlers.set(event, handler);
      const dispose = vi.fn();
      disposers.push(dispose);
      return dispose;
    },
    shellEnv: {
      register(spec) {
        shellSpecs.push(spec);
        const dispose = vi.fn();
        disposers.push(dispose);
        return dispose;
      },
    },
    logger,
    effect(fn) {
      const cleanup = fn();
      disposeCallbacks.push(cleanup);
      return cleanup;
    },
    ...overrides,
  };
  return { ctx, handlers, shellSpecs, disposers, disposeCallbacks, logger };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function assertUserMessages(messages: unknown[]): void {
  for (const raw of messages) {
    const message = raw as Record<string, unknown>;
    expect(typeof message.id).toBe("string");
    expect((message.id as string).length).toBeGreaterThan(0);
    expect(message.role).toBe("user");
    const source = message.source as { kind?: unknown } | undefined;
    expect(source).toBeDefined();
    expect(typeof source?.kind).toBe("string");
  }
}

/**
 * Mirrors the standard-preset listeners (dsh-tool-skill and
 * dsh-agent-instructions) that read `message.source.kind` on every payload
 * message before returning the enter decision.
 */
function strictNext(payload: { messages?: unknown[] }) {
  return () => {
    for (const raw of payload.messages ?? []) {
      const source = (raw as { source?: { kind?: unknown } }).source;
      const kind = (source as { kind?: unknown }).kind;
      expect(typeof kind).toBe("string");
    }
    return { kind: "enter", messages: payload.messages ?? [] };
  };
}

function enterNext(payload: { messages?: unknown[] }) {
  return () => ({ kind: "enter", messages: payload.messages ?? [] });
}

describe("dsh plugin lifecycle", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-plugin-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("registers pre-step and shell identity and unwinds on dispose", () => {
    const fake = fakeContext();
    apply(fake.ctx);
    expect([...fake.handlers.keys()]).toEqual(["subagent/end", "agent/pre-step"]);
    expect(fake.shellSpecs).toHaveLength(1);
    expect(
      fake.shellSpecs[0].resolve({
        agent: { session: { header: { id: "s1", cwd: root } } },
      }),
    ).toEqual({
      DSH_PHRONIA_CONTEXT_ID: "dsh_s1",
    });
    expect(fake.disposeCallbacks).toHaveLength(1);
    fake.disposeCallbacks[0]();
    for (const dispose of fake.disposers) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps shell identity inert outside a .phronia project", () => {
    const outside = fs.mkdtempSync(
      path.join(os.tmpdir(), "phronia-dsh-outside-"),
    );
    try {
      const fake = fakeContext();
      apply(fake.ctx);
      expect(
        fake.shellSpecs[0].resolve({
          agent: { session: { header: { id: "s1", cwd: outside } } },
        }),
      ).toEqual({});
      // No cwd at all is also inert: the session cannot be proven a project.
      expect(
        fake.shellSpecs[0].resolve({
          agent: { session: { header: { id: "s2" } } },
        }),
      ).toEqual({});
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("degrades without pre-step or shellEnv instead of failing load", () => {
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    expect(() => apply({ logger })).not.toThrow();
    const messages = logger.warn.mock.calls.map((call) => String(call[0]));
    expect(messages).toHaveLength(4);
    expect(messages.some((line) => line.includes("agent/pre-step is unavailable"))).toBe(true);
    expect(messages.some((line) => line.includes("shellEnv is unavailable"))).toBe(true);
    expect(messages.some((line) => line.includes("tools service is unavailable"))).toBe(true);
    expect(messages.some((line) => line.includes("commands are unavailable"))).toBe(true);
  });

  it("does nothing when disabled", () => {
    const fake = fakeContext();
    apply(fake.ctx, { enabled: false });
    expect(fake.handlers.size).toBe(0);
    expect(fake.shellSpecs).toHaveLength(0);
    expect(fake.logger.warn).toHaveBeenCalledTimes(1);
  });

  it("injects once, dedupes unchanged turns, and replaces changed state", async () => {
    const fake = fakeContext();
    const calls: ContextBridgeOptions[] = [];
    let text = "breadcrumb";
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      calls.push(options);
      return bridgeResponse(text);
    });
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
    );
    const payload = {
      agent: { session: { header: { id: "s1" } } },
      cwd: root,
      messages: [] as unknown[],
      step: 1,
    };

    const first = (await handler(payload, enterNext(payload))) as {
      kind: string;
      messages: unknown[];
    };
    expect(calls[0].event).toBe("session-start");
    expect(payload.messages).toHaveLength(0);
    expect(first.messages).toHaveLength(1);
    expect(JSON.stringify(first.messages[0])).toContain("breadcrumb");
    expect(fs.existsSync(hostEvidencePath(root))).toBe(true);

    const step2 = { ...payload, step: 2 };
    const second = (await handler(step2, enterNext(step2))) as {
      kind: string;
      messages: unknown[];
    };
    expect(calls[1].event).toBe("user-prompt");
    expect(payload.messages).toHaveLength(0);
    expect(JSON.stringify(second)).not.toContain("breadcrumb");

    text = "changed";
    const changed = { ...payload, step: 3, messages: [] as unknown[] };
    const third = (await handler(changed, enterNext(changed))) as {
      kind: string;
      messages: unknown[];
    };
    expect(calls[2].event).toBe("user-prompt");
    expect(changed.messages).toHaveLength(0);
    expect(third.messages).toHaveLength(1);
    expect(JSON.stringify(third.messages[0])).toContain("changed");
  });

  it("re-injects after compaction when session projections lose the marker", async () => {
    let visible = true;
    const has = vi.fn(() => visible);
    const fake = fakeContext({
      sessionProjections: { has },
    });
    const calls: ContextBridgeOptions[] = [];
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      calls.push(options);
      return bridgeResponse("breadcrumb");
    });
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
    );
    const payload = {
      agent: { session: { header: { id: "s1" } } },
      cwd: root,
      messages: [] as unknown[],
      step: 1,
    };
    const first = (await handler(payload, enterNext(payload))) as {
      messages: unknown[];
    };
    expect(payload.messages).toHaveLength(0);
    expect(first.messages).toHaveLength(1);

    const step2 = { ...payload, step: 2 };
    const second = (await handler(step2, enterNext(step2))) as {
      messages: unknown[];
    };
    expect(calls[1].event).toBe("user-prompt");
    expect(payload.messages).toHaveLength(0);
    expect(JSON.stringify(second)).not.toContain("breadcrumb");

    visible = false;
    const step3 = { ...payload, step: 3 };
    const third = (await handler(step3, enterNext(step3))) as {
      messages: unknown[];
    };
    expect(calls[2].event).toBe("session-start");
    expect(payload.messages).toHaveLength(0);
    expect(third.messages).toHaveLength(1);
    expect(has).toHaveBeenCalled();
  });

  it("injects an enter decision and detects compaction from 0.4 session history", async () => {
    const fake = fakeContext();
    const calls: ContextBridgeOptions[] = [];
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      calls.push(options);
      return bridgeResponse("breadcrumb");
    });
    let visibleMessages: unknown[] = [];
    const deriveMessages = vi.fn(() => visibleMessages);
    const session = {
      header: { id: "s1", cwd: root },
      deriveMessages,
    };
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
      },
    );
    const user = (id: string, text: string) => ({
      id,
      role: "user",
      content: [{ type: "text", text }],
      source: { kind: "user" },
    });
    const first = {
      agent: { session },
      messages: [user("u1", "continue")],
      turn: 1,
      step: 1,
    };
    const entered = (await handler(first, () => ({
      kind: "enter",
      messages: first.messages,
    }))) as { kind: string; messages: unknown[] };
    expect(entered.kind).toBe("enter");
    expect(JSON.stringify(entered.messages)).toContain("breadcrumb");
    expect(JSON.stringify(entered.messages)).toContain("phronia");

    visibleMessages = entered.messages;
    const second = {
      ...first,
      step: 2,
      messages: [user("u2", "continue")],
    };
    const continued = (await handler(second, () => ({
      kind: "enter",
      messages: second.messages,
    }))) as { kind: string; messages: unknown[] };
    expect(continued.messages).toHaveLength(1);
    expect(JSON.stringify(continued.messages)).not.toContain("breadcrumb");
    expect(calls[1]?.event).toBe("user-prompt");
    expect(deriveMessages).toHaveBeenCalled();

    visibleMessages = [];
    const compacted = {
      ...first,
      step: 3,
      messages: [user("u3", "continue")],
    };
    const recovered = (await handler(compacted, () => ({
      kind: "enter",
      messages: compacted.messages,
    }))) as { kind: string; messages: unknown[] };
    expect(calls[2]?.event).toBe("session-start");
    expect(recovered.messages).toHaveLength(2);
    expect(JSON.stringify(recovered.messages[0])).toContain("breadcrumb");
  });

  it("keeps the pre-step payload read-only and returns identified user messages", async () => {
    const fake = fakeContext();
    const runContext = vi.fn(async () => bridgeResponse("breadcrumb"));
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
    );
    const userMessage = {
      id: "user-1",
      role: "user",
      content: [{ type: "text", text: "continue" }],
      source: { kind: "user" },
    };
    const payload = deepFreeze({
      agent: { session: { header: { id: "s1" } } },
      cwd: root,
      messages: [userMessage],
      step: 1,
    });
    const snapshot = JSON.stringify(payload);
    const decision = (await handler(payload, strictNext(payload))) as {
      kind: string;
      messages: unknown[];
    };
    expect(JSON.stringify(payload)).toBe(snapshot);
    expect(decision.kind).toBe("enter");
    expect(decision.messages).toHaveLength(2);
    assertUserMessages(decision.messages);
    expect(decision.messages[0]).toMatchObject({
      role: "user",
      source: { kind: "phronia" },
    });
    expect(JSON.stringify(decision.messages[0])).toContain("breadcrumb");
    expect(decision.messages[1]).toBe(userMessage);
  });

  it("keeps a child pre-step payload read-only and returns a valid child message", async () => {
    const fake = fakeContext();
    const runContext = vi.fn(async () => bridgeResponse("child context"));
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
    );
    const childMessage = {
      id: "child-prompt-1",
      role: "user",
      content: [
        {
          type: "text",
          text: "Active task: .phronia/tasks/x\nYou are phronia-agent-implement.",
        },
      ],
      source: { kind: "user" },
    };
    const payload = deepFreeze({
      agent: {
        type: "subagent",
        parentSessionId: "parent",
        session: { header: { id: "child" } },
      },
      cwd: root,
      messages: [childMessage],
      step: 1,
    });
    const snapshot = JSON.stringify(payload);
    const decision = (await handler(payload, strictNext(payload))) as {
      kind: string;
      messages: unknown[];
    };
    expect(JSON.stringify(payload)).toBe(snapshot);
    expect(runContext).toHaveBeenCalledTimes(1);
    expect(decision.kind).toBe("enter");
    expect(decision.messages).toHaveLength(2);
    assertUserMessages(decision.messages);
    expect(decision.messages[0]).toMatchObject({
      role: "user",
      source: { kind: "phronia" },
    });
    expect(JSON.stringify(decision.messages[0])).toContain("child context");
    expect(decision.messages[1]).toBe(childMessage);
  });

  it("skips subagent sessions in Phase 1", async () => {
    const fake = fakeContext();
    const runContext = vi.fn(async () => bridgeResponse("child"));
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
    );
    const payload = {
      agent: { session: { header: { id: "child" } }, parentSessionId: "parent" },
      cwd: root,
      messages: [{ role: "user", content: "work" }],
      step: 1,
    };
    await handler(payload, () => "next");
    expect(runContext).not.toHaveBeenCalled();
    expect(payload.messages).toHaveLength(1);
  });

  it("skips injection outside a .phronia project", async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-bare-"));
    try {
      const fake = fakeContext();
      const runContext = vi.fn(async () => bridgeResponse("breadcrumb"));
      const handler = createPreStepHandler(
        fake.ctx,
        resolveConfig(undefined),
        handshake,
        { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
      );
      await handler(
        {
          agent: { session: { header: { id: "s1" } } },
          cwd: bare,
          messages: [],
          step: 1,
        },
        () => "next",
      );
      expect(runContext).not.toHaveBeenCalled();
      expect(fs.existsSync(hostEvidencePath(bare))).toBe(false);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it("honors the optional skip keyword", async () => {
    const fake = fakeContext();
    const runContext = vi.fn(async () => bridgeResponse("breadcrumb"));
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig({ skipKeyword: "no-phronia" }),
      handshake,
      { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
    );
    await handler(
      {
        agent: { session: { header: { id: "s1" } } },
        cwd: root,
        messages: [{ role: "user", content: "no-phronia please" }],
        step: 1,
      },
      () => "next",
    );
    expect(runContext).not.toHaveBeenCalled();
  });

  it("logs one diagnostic per failure code and never blocks the turn", async () => {
    const fake = fakeContext();
    const runContext = vi.fn(async () => ({
      ok: false as const,
      code: "invalid-json" as const,
      diagnostic: "bad output",
    }));
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      { runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge, env: {} },
    );
    const next = vi.fn(() => "next");
    const base = {
      agent: { session: { header: { id: "s1" } } },
      cwd: root,
      messages: [] as unknown[],
    };
    expect(await handler({ ...base, step: 1 }, next)).toBe("next");
    expect(await handler({ ...base, step: 2 }, next)).toBe("next");
    expect(fake.logger.warn).toHaveBeenCalledTimes(1);
    expect(fake.logger.warn.mock.calls[0][0]).toContain("bad output");
  });

  it("registers every optional surface the host exposes", () => {
    const fake = fakeContext();
    const tools: DshToolDefinition[] = [];
    const commands: DshCommandDefinition[] = [];
    const toolDispose = vi.fn();
    apply({
      ...fake.ctx,
      tools: {
        register(definition) {
          tools.push(definition);
          return toolDispose;
        },
      },
      commands: {
        register(definition) {
          commands.push(definition);
          return vi.fn();
        },
      },
      subagents: {
        startActivation: vi.fn(),
        getProvider: () => ({}),
      },
    });
    expect([...fake.handlers.keys()].sort()).toEqual([
      "agent/pre-step",
      "subagent/end",
      "tools/pre-execute",
    ]);
    expect(tools.map((tool) => tool.name)).toEqual([
      "phronia_wait",
      "phronia_dispatch",
    ]);
    expect(commands).toHaveLength(3);
    expect(fake.disposeCallbacks).toHaveLength(1);
    fake.disposeCallbacks[0]();
    expect(toolDispose).toHaveBeenCalledTimes(2);
  });

  it("enables the 0.4 command envelope and resolves the live working directory", async () => {
    const registered: DshCommandDefinition[] = [];
    const session = { header: { id: "s-live", cwd: "/stale/header" } };
    const fake = fakeContext({
      get: (name: string) =>
        name === "workingDirectory"
          ? { get: (candidate: unknown) => (candidate === session ? root : null) }
          : undefined,
    });
    apply(
      {
        ...fake.ctx,
        commands: {
          register(definition) {
            registered.push(definition);
            return vi.fn();
          },
        },
      },
      { harnessVersion: "0.4.0-rc.2" },
    );
    expect(
      fake.shellSpecs[0]?.resolve({ agent: { session } }),
    ).toEqual({ DSH_PHRONIA_CONTEXT_ID: "dsh_s-live" });
    const result = await registered[0]?.handler({
      commandId: "cmd-v3",
      rawInput: "",
      attachments: [{}],
      signal: new AbortController().signal,
      agent: { session },
    });
    expect(result).toMatchObject({ kind: "success" });
    expect(typeof result === "object" ? result.text : result).toContain(
      "takes no arguments",
    );
  });

  it("adds the concrete host capability line to injected context", async () => {
    const fake = fakeContext();
    const runContext = vi.fn(async () => bridgeResponse("breadcrumb"));
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig({ harnessVersion: "0.2.2" }),
      {
        ...handshake,
        capabilities: {
          ...capabilities,
          wait: true,
          commands: true,
          subagentBackground: "foreground-only",
        },
      },
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
      },
    );
    const payload = {
      agent: { session: { header: { id: "s1" } } },
      cwd: root,
      messages: [] as unknown[],
      step: 1,
    };
    const decision = (await handler(payload, enterNext(payload))) as {
      kind: string;
      messages: unknown[];
    };
    expect(payload.messages).toHaveLength(0);
    const rendered = JSON.stringify(decision.messages[0]);
    expect(rendered).toContain("Phronia dsh host:");
    expect(rendered).toContain("phronia_dispatch=no");
    expect(rendered).toContain("phronia_wait=yes");
    expect(rendered).toContain("subagent_background=foreground-only");
  });

  it("does not duplicate a dispatch injection in the child fallback", async () => {
    const fake = fakeContext();
    const registry = new DispatchInjections();
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      if (options.event === "subagent-spawn") return bridgeResponse("context");
      return bridgeResponse("breadcrumb");
    });
    const dispatch = createDispatchHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
        registry,
      },
    );
    const accepted = await dispatch(
      {
        tool: "subagent",
        args: {
          prompt:
            "Active task: .phronia/tasks/x\nYou are phronia-agent-implement.",
        },
        agent: { session: { header: { id: "parent" } } },
        cwd: root,
      },
      () => "next",
    );
    expect(accepted).toEqual({ kind: "allow" });

    const child = {
      agent: {
        type: "subagent",
        parentSessionId: "parent",
        session: { header: { id: "child" } },
      },
      cwd: root,
      messages: [
        {
          role: "user",
          content:
            "Active task: .phronia/tasks/x\nYou are phronia-agent-implement.",
        },
      ],
      step: 1,
    };
    const handler = createPreStepHandler(
      fake.ctx,
      resolveConfig(undefined),
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
        registry,
      },
    );
    const first = (await handler(child, enterNext(child))) as {
      kind: string;
      messages: unknown[];
    };
    // The dispatch evaluated the plan once; the child reused the cached plan.
    expect(runContext).toHaveBeenCalledTimes(1);
    expect(child.messages).toHaveLength(1);
    expect(first.messages).toHaveLength(2);
    expect(JSON.stringify(first.messages[0])).toContain("context");

    const second = (await handler(child, enterNext(child))) as {
      kind: string;
      messages: unknown[];
    };
    expect(runContext).toHaveBeenCalledTimes(1);
    expect(child.messages).toHaveLength(1);
    expect(second.messages).toHaveLength(1);
    expect(JSON.stringify(second)).not.toContain("context");
  });

  it("writes evidence for every registered surface", async () => {
    const cli = path.join(root, "fake-phronia");
    fs.writeFileSync(
      cli,
      `#!/bin/sh
cat >/dev/null
printf '%s\\n' '{"schemaVersion":1,"blocks":[{"id":"b","text":"breadcrumb","priority":0}],"mutations":[],"session":{"key":"dsh_s1","task":null,"taskStale":false}}'
`,
      { mode: 0o755 },
    );
    const fake = fakeContext();
    apply(
      {
        ...fake.ctx,
        tools: { register: () => vi.fn() },
        commands: { register: () => vi.fn() },
        subagents: {},
      },
      { cliPath: cli, harnessVersion: "0.2.0" },
    );
    const handler = fake.handlers.get("agent/pre-step");
    await handler?.(
      {
        agent: { session: { header: { id: "s1" } } },
        cwd: root,
        messages: [],
        step: 1,
      },
      () => "next",
    );
    const evidence = JSON.parse(
      fs.readFileSync(hostEvidencePath(root), "utf8"),
    ) as {
      events: string[];
      capabilities: Record<string, unknown>;
    };
    expect(evidence.events).toEqual(
      expect.arrayContaining([
        "agent/pre-step",
        "tools/pre-execute",
        "subagent/end",
        "commands",
        "shell/env",
      ]),
    );
    expect(evidence.capabilities).toMatchObject({
      sessionStart: true,
      workflowState: true,
      subagentContext: true,
      dispatchAdmission: "block",
      shellIdentity: true,
      wait: true,
      commands: true,
      subagentBackground: "supported",
    });
  });
});
