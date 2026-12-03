import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../src/config.js";
import type {
  ContextBridgeOptions,
  ContextBridgeResult,
} from "../src/context-bridge.js";
import {
  buildChildPrompt,
  createDispatchTool,
  type DispatchToolResult,
} from "../src/dispatch.js";
import type { DshHandshakeMeta } from "../src/handshake.js";
import { DispatchInjections } from "../src/injection.js";
import { SettlementLedger } from "../src/ledger.js";

const config = resolveConfig(undefined);
const handshake: DshHandshakeMeta = {
  harnessVersion: "0.2.2",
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
    subagentBackground: "foreground-only",
  },
};

function accept(text = "context"): ContextBridgeResult {
  return {
    ok: true,
    response: {
      schemaVersion: 1,
      blocks: [{ id: "subagent-context", text, priority: 0 }],
      mutations: [],
      session: {
        key: "dsh_parent",
        task: ".phronia/tasks/demo-task",
        taskStale: false,
      },
    },
  };
}

function denied(): ContextBridgeResult {
  return {
    ok: true,
    response: {
      schemaVersion: 1,
      blocks: [],
      mutations: [
        {
          op: "deny",
          code: "DISPATCH_TASK_NOT_IN_PROGRESS",
          reason: "task is planning",
          next: ["start the task"],
        },
      ],
      session: { key: "dsh_parent", task: null, taskStale: false },
    },
  };
}

function fakeHost(options: {
  activation?: Record<string, unknown>;
  failFirst?: Error;
} = {}) {
  const startActivation = vi.fn(async () =>
    options.failFirst
      ? Promise.reject(options.failFirst)
      : {
          childId: "session-child-1",
          name: "phronia-agent-implement",
          ...options.activation,
        },
  );
  const getProvider = vi.fn(() => ({ name: "spawn" }));
  return {
    host: { subagents: { startActivation, getProvider }, logger: { warn: vi.fn() } },
    startActivation,
    getProvider,
  };
}

describe("buildChildPrompt", () => {
  it("puts Active task first and names exactly one role skill", () => {
    const prompt = buildChildPrompt(
      "implement",
      ".phronia/tasks/demo-task",
      "Implement the task.",
    );
    expect(prompt.split("\n")[0]).toBe("Active task: .phronia/tasks/demo-task");
    expect(prompt).toContain("phronia-agent-implement");
    expect(prompt).toContain("Implement the task.");
  });

  it("strips a duplicate leading Active task line from the user prompt", () => {
    const prompt = buildChildPrompt(
      "check",
      ".phronia/tasks/demo-task",
      "Active task: .phronia/tasks/demo-task\nReview the change.",
    );
    expect(prompt.match(/Active task:/g)).toHaveLength(1);
    expect(prompt).toContain("Review the change.");
  });
});

describe("phronia_dispatch", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-dispatch-tool-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function harness(
    result: ContextBridgeResult,
    host = fakeHost(),
    ledger = new SettlementLedger(),
    registry = new DispatchInjections(),
  ) {
    const calls: ContextBridgeOptions[] = [];
    const runContext = vi.fn(async (options: ContextBridgeOptions) => {
      calls.push(options);
      return result;
    });
    const dispatch = createDispatchTool(host.host, config, handshake, {
      runContext: runContext as unknown as typeof import("../src/context-bridge.js").runContextBridge,
      env: {},
      ledger,
      registry,
    });
    return { calls, dispatch, host, ledger, registry, runContext };
  }

  function exec() {
    return {
      agent: { session: { header: { id: "parent", cwd: root } } },
      signal: new AbortController().signal,
    };
  }

  it("starts exactly one child and returns its stable id/name", async () => {
    const ledger = new SettlementLedger();
    const { calls, dispatch, host, registry } = harness(accept(), fakeHost(), ledger);
    const result = (await dispatch.definition.execute(
      {
        role: "implement",
        task_ref: ".phronia/tasks/demo-task",
        prompt: "Implement it.",
      },
      exec(),
    )) as DispatchToolResult;

    expect(result).toMatchObject({
      childId: "session-child-1",
      name: "phronia-agent-implement",
      state: "started",
      role: "implement",
    });
    expect(host.startActivation).toHaveBeenCalledTimes(1);
    expect(calls[0]).toMatchObject({
      event: "subagent-spawn",
      sessionId: "parent",
      parentSessionId: "parent",
      agentType: "implement",
      taskRef: ".phronia/tasks/demo-task",
      allowSingleSessionFallback: false,
      toolName: "phronia_dispatch",
    });
    const spec = host.startActivation.mock.calls[0][0] as {
      provider: string;
      label: string;
      name: string;
      prompt: { type: string; text: string }[];
      delivery: string;
    };
    expect(spec).toMatchObject({
      provider: "spawn",
      label: "phronia-implement",
      name: "phronia-agent-implement",
      delivery: "parent",
    });
    expect(spec.prompt[0].text.split("\n")[0]).toBe(
      "Active task: .phronia/tasks/demo-task",
    );
    expect(ledger.getById("session-child-1", "parent")).toBeNull();
    expect(ledger.dispatchOf("session-child-1")).toMatchObject({
      name: "phronia-agent-implement",
      parentSessionId: "parent",
    });
    // The allowed plan is cached for the child's first pre-step.
    expect(registry.get("implement", ".phronia/tasks/demo-task")).not.toBeNull();
  });

  it("denies a planning task before any child exists", async () => {
    const { dispatch, host, ledger } = harness(denied());
    const result = (await dispatch.definition.execute(
      {
        role: "implement",
        task_ref: ".phronia/tasks/blocked-task",
        prompt: "Implement it.",
      },
      exec(),
    )) as DispatchToolResult;
    expect(result).toMatchObject({
      state: "denied",
      code: "DISPATCH_TASK_NOT_IN_PROGRESS",
    });
    expect(result.reason).toContain("task is planning");
    expect(host.startActivation).not.toHaveBeenCalled();
    expect(ledger.size()).toBe(0);
  });

  it("fails closed when the host has no public start API", async () => {
    const { dispatch } = harness(accept(), {
      host: { subagents: {}, logger: { warn: vi.fn() } },
      startActivation: vi.fn(),
      getProvider: vi.fn(),
    });
    const result = (await dispatch.definition.execute(
      { role: "implement", task_ref: ".phronia/tasks/demo-task", prompt: "x" },
      exec(),
    )) as DispatchToolResult;
    expect(result).toMatchObject({
      state: "unavailable",
      code: "DISPATCH_API_UNAVAILABLE",
    });
  });

  it("fails closed when the configured provider is not registered", async () => {
    const host = fakeHost();
    host.getProvider.mockReturnValue(undefined as never);
    const { dispatch } = harness(accept(), host);
    const result = (await dispatch.definition.execute(
      { role: "implement", task_ref: ".phronia/tasks/demo-task", prompt: "x" },
      exec(),
    )) as DispatchToolResult;
    expect(result).toMatchObject({
      state: "unavailable",
      code: "DISPATCH_PROVIDER_UNAVAILABLE",
    });
    expect(host.startActivation).not.toHaveBeenCalled();
  });

  it("never returns a guessed handle when the host omits the child id", async () => {
    const host = fakeHost({ activation: { childId: undefined } });
    const { dispatch, ledger } = harness(accept(), host);
    const result = (await dispatch.definition.execute(
      { role: "implement", task_ref: ".phronia/tasks/demo-task", prompt: "x" },
      exec(),
    )) as DispatchToolResult;
    expect(result).toMatchObject({
      state: "failed",
      code: "DISPATCH_CHILD_ID_MISSING",
    });
    expect(result.childId).toBeUndefined();
    expect(ledger.size()).toBe(0);
  });

  it("retries without the default name when the host rejects a duplicate", async () => {
    const startActivation = vi
      .fn()
      .mockRejectedValueOnce(new Error("agent name already taken"))
      .mockResolvedValueOnce({
        childId: "session-child-2",
        name: "agent-3",
      });
    const host = {
      subagents: {
        startActivation,
        getProvider: () => ({ name: "spawn" }),
      },
      logger: { warn: vi.fn() },
    };
    const { dispatch } = harness(accept(), {
      host,
      startActivation,
      getProvider: vi.fn(),
    });
    const result = (await dispatch.definition.execute(
      { role: "check", task_ref: ".phronia/tasks/demo-task", prompt: "x" },
      exec(),
    )) as DispatchToolResult;
    expect(result).toMatchObject({
      state: "started",
      childId: "session-child-2",
      name: "agent-3",
    });
    expect(startActivation).toHaveBeenCalledTimes(2);
    expect(
      (startActivation.mock.calls[1][0] as { name?: string }).name,
    ).toBeUndefined();
  });
});
