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
  type DshPluginContext,
  type DshPreStepHandler,
} from "../src/index.js";
import type { DshShellEnvSpec } from "../src/session-env.js";

const capabilities: DshHandshakeCapabilities = {
  sessionStart: true,
  workflowState: true,
  subagentContext: false,
  dispatchAdmission: "inject",
  shellIdentity: true,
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
    onDispose(callback) {
      disposeCallbacks.push(callback);
    },
    ...overrides,
  };
  return { ctx, handlers, shellSpecs, disposers, disposeCallbacks, logger };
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
    expect([...fake.handlers.keys()]).toEqual(["agent/pre-step"]);
    expect(fake.shellSpecs).toHaveLength(1);
    expect(fake.shellSpecs[0].resolve({ agent: { session: { header: { id: "s1" } } } })).toEqual({
      DSH_PHRONIA_CONTEXT_ID: "dsh_s1",
    });
    expect(fake.disposeCallbacks).toHaveLength(1);
    fake.disposeCallbacks[0]();
    for (const dispose of fake.disposers) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });

  it("degrades without pre-step or shellEnv instead of failing load", () => {
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    expect(() => apply({ logger })).not.toThrow();
    expect(logger.warn).toHaveBeenCalledTimes(2);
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

    await handler(payload, () => "next");
    expect(calls[0].event).toBe("session-start");
    expect(payload.messages).toHaveLength(1);
    expect(fs.existsSync(hostEvidencePath(root))).toBe(true);

    await handler({ ...payload, step: 2 }, () => "next");
    expect(calls[1].event).toBe("user-prompt");
    expect(payload.messages).toHaveLength(1);

    text = "changed";
    const changed = { ...payload, step: 3, messages: [] as unknown[] };
    await handler(changed, () => "next");
    expect(calls[2].event).toBe("user-prompt");
    expect(changed.messages).toHaveLength(1);
    expect(JSON.stringify(changed.messages[0])).toContain("changed");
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
    await handler(payload, () => "next");
    expect(payload.messages).toHaveLength(1);

    await handler({ ...payload, step: 2 }, () => "next");
    expect(calls[1].event).toBe("user-prompt");
    expect(payload.messages).toHaveLength(1);

    visible = false;
    await handler({ ...payload, step: 3 }, () => "next");
    expect(calls[2].event).toBe("session-start");
    expect(payload.messages).toHaveLength(1);
    expect(has).toHaveBeenCalled();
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
});
