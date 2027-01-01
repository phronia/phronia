import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../src/config.js";
import type {
  ContextBridgeOptions,
  ContextBridgeResult,
} from "../src/context-bridge.js";
import type { DshHandshakeMeta } from "../src/handshake.js";
import { DispatchInjections } from "../src/injection.js";
import {
  createDispatchHandler,
  normalizeDshRole,
  parseActiveTask,
  resolveChildContext,
  roleFromText,
} from "../src/subagent.js";

import type { DshContextResponse } from "../src/messages.js";

const config = resolveConfig(undefined);
const handshake: DshHandshakeMeta = {
  harnessVersion: "0.2.0",
  adapterId: "dsh@v2",
  events: [],
  capabilities: {
    sessionStart: true,
    workflowState: true,
    subagentContext: true,
    dispatchAdmission: "block",
    shellIdentity: true,
    dispatch: true,
    wait: true,
    commands: true,
    subagentBackground: "supported",
  },
};

function accept(text: string): ContextBridgeResult {
  return {
    ok: true,
    response: {
      schemaVersion: 1,
      blocks: [{ id: "subagent-context", text, priority: 0 }],
      mutations: [],
      session: {
        key: "dsh_parent",
        task: ".phronia/tasks/x",
        taskStale: false,
      },
    },
  };
}

function mutation(response: DshContextResponse): ContextBridgeResult {
  return { ok: true, response };
}

function dispatchPayload(overrides: Record<string, unknown> = {}) {
  return {
    tool: "subagent",
    args: {
      prompt:
        "Active task: .phronia/tasks/x\nYou are phronia-agent-implement. Implement it.",
      subagent_type: "phronia-agent-implement",
    },
    agent: { session: { header: { id: "parent" } } },
    cwd: "/tmp/project",
    ...overrides,
  };
}

describe("dispatch role and task parsing", () => {
  it("normalizes current and legacy role names", () => {
    expect(normalizeDshRole("phronia-agent-implement")).toBe("implement");
    expect(normalizeDshRole("trellis-agent-check")).toBe("check");
    expect(normalizeDshRole("phronia-research")).toBe("research");
    expect(normalizeDshRole("implement")).toBe("implement");
    expect(normalizeDshRole("unrelated")).toBeNull();
  });

  it("finds a role token in a prompt", () => {
    expect(roleFromText("You are trellis-agent-research")).toBe("research");
    expect(roleFromText("plain prompt")).toBeNull();
  });

  it("reads Active task from the first non-empty line only", () => {
    expect(parseActiveTask("Active task: .phronia/tasks/x\nmore")).toBe(
      ".phronia/tasks/x",
    );
    expect(parseActiveTask("\nActive task: .phronia/tasks/y")).toBe(
      ".phronia/tasks/y",
    );
    expect(parseActiveTask("intro\nActive task: .phronia/tasks/z")).toBeNull();
  });
});

describe("tools/pre-execute dispatch", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-dispatch-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function harness(
    result: ContextBridgeResult,
    registry = new DispatchInjections(),
  ) {
    const calls: ContextBridgeOptions[] = [];
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      calls.push(options);
      return result;
    });
    const ctx = { logger: { warn: vi.fn() } };
    const handler = createDispatchHandler(ctx, config, handshake, {
      runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
      env: {},
      registry,
    });
    return { calls, ctx, handler, runContext, registry };
  }

  it("is admission-only: allows a valid dispatch and never attaches context", async () => {
    const payload = dispatchPayload({ cwd: root });
    const before = JSON.parse(JSON.stringify(payload));
    const { calls, handler } = harness(accept("materialized context"));

    const decision = await handler(payload, () => ({ kind: "next" }));

    expect(decision).toEqual({ kind: "allow" });
    expect(decision).not.toHaveProperty("additionalContexts");
    expect(decision).not.toHaveProperty("content");
    expect(payload).toEqual(before);
    expect(calls[0]).toMatchObject({
      event: "subagent-spawn",
      sessionId: "parent",
      parentSessionId: "parent",
      agentType: "implement",
      taskRef: ".phronia/tasks/x",
      allowSingleSessionFallback: false,
      toolName: "subagent",
    });
  });

  it("maps a deny mutation to a model-visible deny with next steps", async () => {
    const denied = mutation({
      schemaVersion: 1,
      blocks: [],
      mutations: [
        {
          op: "deny",
          code: "DISPATCH_BUSY",
          reason: "another mutating child is active",
          next: ["wait for the child", "or work inline"],
        },
      ],
    });
    const { handler } = harness(denied);

    const decision = await handler(dispatchPayload({ cwd: root }), () => "next");
    expect(decision).toMatchObject({ kind: "deny" });
    const reason = (decision as { reason: string }).reason;
    expect(reason).toContain("DISPATCH_BUSY");
    expect(reason).toContain("another mutating child is active");
    expect(reason).toContain("wait for the child");
  });

  it("maps a deny to ask when the host requires approval", async () => {
    const denied = mutation({
      schemaVersion: 1,
      blocks: [],
      mutations: [{ op: "deny", reason: "needs approval" }],
    });
    const calls: ContextBridgeOptions[] = [];
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      calls.push(options);
      return denied;
    });
    const handler = createDispatchHandler(
      { logger: { warn: vi.fn() } },
      resolveConfig({ dispatchAdmission: "ask" }),
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
      },
    );
    const decision = await handler(dispatchPayload({ cwd: root }), () => "next");
    expect(decision).toMatchObject({ kind: "ask" });
    expect((decision as { reason: string }).reason).toContain("needs approval");
  });

  it("caches the plan and injects a prompt mutation at the child's first step", async () => {
    const plan = mutation({
      schemaVersion: 1,
      blocks: [],
      mutations: [{ op: "set-prompt", value: "wrapped prompt", marker: "m" }],
    });
    const { handler, ctx, registry } = harness(plan);

    const decision = await handler(dispatchPayload({ cwd: root }), () => "next");
    expect(decision).toEqual({ kind: "allow" });
    expect(decision).not.toHaveProperty("additionalContexts");

    const child = {
      agent: {
        type: "subagent",
        parentSessionId: "parent",
        session: { header: { id: "child" } },
      },
      cwd: root,
      step: 1,
      messages: [
        {
          role: "user",
          content:
            "Active task: .phronia/tasks/x\nYou are phronia-agent-implement.",
        },
      ],
    };
    const childRun = vi.fn(async () => {
      throw new Error("cached plan should avoid a second bridge call");
    });
    const rendered = await resolveChildContext(child, ctx, config, handshake, {
      runContext: childRun as unknown as typeof import("../src/context-bridge.js").runContextBridge,
      env: {},
      registry,
    });
    expect(rendered).not.toBeNull();
    expect(childRun).not.toHaveBeenCalled();
    expect(rendered?.rendered).toContain("wrapped prompt");
    expect(child.messages).toHaveLength(1);
    expect(ctx.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("cannot rewrite sub-agent arguments"),
    );
  });

  it("calls next() on a bridge failure and never blocks", async () => {
    const failed: ContextBridgeResult = {
      ok: false,
      code: "invalid-json",
      diagnostic: "bad output",
    };
    const { handler, ctx } = harness(failed);
    const next = vi.fn(() => "next");
    expect(await handler(dispatchPayload({ cwd: root }), next)).toBe("next");
    expect(next).toHaveBeenCalledTimes(1);
    expect(ctx.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("bad output"),
    );
  });

  it("ignores non-subagent tools and non-Phronia prompts", async () => {
    const { handler, runContext } = harness(accept("unused"));
    expect(
      await handler(
        { ...dispatchPayload({ cwd: root }), tool: "shell" },
        () => "next",
      ),
    ).toBe("next");
    expect(
      await handler(
        {
          tool: "subagent",
          args: { prompt: "ordinary child" },
          agent: { session: { header: { id: "parent" } } },
          cwd: root,
        },
        () => "next",
      ),
    ).toBe("next");
    expect(runContext).not.toHaveBeenCalled();
  });

  it("proves a denied dispatch does not create a child", async () => {
    const denied = mutation({
      schemaVersion: 1,
      blocks: [],
      mutations: [{ op: "deny", reason: "policy" }],
    });
    const { handler } = harness(denied);

    // Fake host: the child is created only when the waterfall returns allow.
    let children = 0;
    async function dispatch(payload: unknown): Promise<unknown> {
      const decision = (await handler(payload, () => ({ kind: "allow" }))) as {
        kind: string;
      };
      if (decision.kind === "allow") children += 1;
      return decision;
    }

    const decision = await dispatch(dispatchPayload({ cwd: root }));
    expect(decision).toMatchObject({ kind: "deny" });
    expect(children).toBe(0);
  });

  it("creates a child only for an allowed dispatch", async () => {
    const { handler } = harness(accept("context"));
    let children = 0;
    const decision = (await handler(dispatchPayload({ cwd: root }), () => ({
      kind: "allow",
    }))) as { kind: string };
    if (decision.kind === "allow") children += 1;
    expect(children).toBe(1);
  });
});

describe("child-side fallback", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-child-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function childPayload() {
    return {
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
  }

  it("resolves the child plan at the first step on the primary path", async () => {
    const runContext = vi.fn(async () => accept("child context"));
    const payload = childPayload();
    Object.freeze(payload.messages);
    Object.freeze(payload);
    const rendered = await resolveChildContext(
      payload,
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
        registry: new DispatchInjections(),
      },
    );
    expect(rendered).not.toBeNull();
    expect(runContext).toHaveBeenCalledTimes(1);
    expect(payload.messages).toHaveLength(1);
    expect(rendered?.rendered).toContain("child context");
  });

  it("prefers the session gate over its own project-root probe", async () => {
    const runContext = vi.fn(async () => accept("child context"));
    const observeProjectRoot = vi.fn(() => null);
    const rendered = await resolveChildContext(
      childPayload(),
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
        registry: new DispatchInjections(),
        observeProjectRoot,
      },
    );
    expect(rendered).toBeNull();
    expect(observeProjectRoot).toHaveBeenCalledWith("child", root);
    expect(runContext).not.toHaveBeenCalled();
  });

  it("reuses the dispatch plan and resolves it only once", async () => {
    const registry = new DispatchInjections();
    const dispatchRun = vi.fn(async () => accept("dispatch context"));
    const dispatch = createDispatchHandler(
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      {
        runContext: dispatchRun as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
        registry,
      },
    );
    const dispatched = await dispatch(
      dispatchPayload({ cwd: root }),
      () => "next",
    );
    expect(dispatched).toEqual({ kind: "allow" });

    const childRun = vi.fn(async () => accept("should not be called"));
    const payload = childPayload();
    const deps = {
      runContext: childRun as unknown as typeof import("../src/context-bridge.js").runContextBridge,
      env: {},
      registry,
      injected: new Set<string>(),
    };
    const first = await resolveChildContext(
      payload,
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      deps,
    );
    expect(first).not.toBeNull();
    expect(dispatchRun).toHaveBeenCalledTimes(1);
    expect(childRun).not.toHaveBeenCalled();
    expect(payload.messages).toHaveLength(1);
    expect(first?.rendered).toContain("dispatch context");

    const second = await resolveChildContext(
      payload,
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      deps,
    );
    expect(second).toBeNull();
    expect(payload.messages).toHaveLength(1);
  });

  it("never treats a main session as a child session", async () => {
    const runContext = vi.fn(async () => accept("unused"));
    const rendered = await resolveChildContext(
      {
        agent: { session: { header: { id: "main" } } },
        cwd: root,
        messages: [{ role: "user", content: "phronia-agent-implement" }],
      },
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
      },
    );
    expect(rendered).toBeNull();
    expect(runContext).not.toHaveBeenCalled();
  });

  it("recognizes a 0.4 child from the session header and forwards its parent", async () => {
    const calls: ContextBridgeOptions[] = [];
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      calls.push(options);
      return accept("child context");
    });
    const payload = {
      agent: {
        id: "child",
        session: {
          header: {
            id: "child",
            cwd: root,
            origin: "subagent",
            parentSession: "parent",
            delegationDepth: 1,
          },
        },
      },
      messages: [
        {
          id: "prompt-1",
          role: "user",
          content: [
            { type: "text", text: "Agent lead sent a message: " },
            {
              type: "text",
              text: "Active task: .phronia/tasks/x\nYou are phronia-agent-implement.",
            },
          ],
          source: { kind: "user" },
        },
      ],
      turn: 1,
      step: 1,
    };
    const rendered = await resolveChildContext(
      payload,
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      {
        runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
        registry: new DispatchInjections(),
      },
    );
    expect(rendered).not.toBeNull();
    expect(rendered?.rendered).toContain("child context");
    expect(payload.messages).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      event: "subagent-spawn",
      sessionId: "child",
      parentSessionId: "parent",
      agentType: "implement",
      taskRef: ".phronia/tasks/x",
    });
  });

  it("reuses the admission plan when the 0.4 child prompt carries relay attribution", async () => {
    const registry = new DispatchInjections();
    registry.record("check", ".phronia/tasks/x", accept("cached child context").response);
    const childRun = vi.fn(async () => accept("should not be called"));
    const payload = {
      agent: {
        id: "child",
        session: {
          header: {
            id: "child",
            cwd: root,
            origin: "subagent",
            parentSession: "parent",
            delegationDepth: 1,
          },
        },
      },
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Agent lead sent a message: " },
            {
              type: "text",
              text: "Active task: .phronia/tasks/x\nYou are phronia-agent-check. Review it.",
            },
          ],
        },
      ],
      step: 1,
    };
    const rendered = await resolveChildContext(
      payload,
      { logger: { warn: vi.fn() } },
      config,
      handshake,
      {
        runContext: childRun as unknown as typeof import("../src/context-bridge.js").runContextBridge,
        env: {},
        registry,
      },
    );
    expect(rendered).not.toBeNull();
    expect(childRun).not.toHaveBeenCalled();
    expect(rendered?.rendered).toContain("cached child context");
    expect(payload.messages).toHaveLength(1);
  });

  it("does not classify 0.4 side or rewind sessions as subagents", async () => {
    for (const origin of ["side", "rewind"] as const) {
      const runContext = vi.fn(async () => accept("unused"));
      const rendered = await resolveChildContext(
        {
          agent: {
            session: {
              header: {
                id: `${origin}-child`,
                cwd: root,
                origin,
                parentSession: "parent",
              },
            },
          },
          messages: [
            { role: "user", content: "phronia-agent-implement" },
          ],
          step: 1,
        },
        { logger: { warn: vi.fn() } },
        config,
        handshake,
        {
          runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
          env: {},
        },
      );
      expect(rendered, origin).toBeNull();
      expect(runContext).not.toHaveBeenCalled();
    }
  });
});
