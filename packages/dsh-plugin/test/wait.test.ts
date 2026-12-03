import { describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../src/config.js";
import { SettlementLedger } from "../src/ledger.js";
import {
  createWaitTool,
  type DshSubagentEntry,
  type WaitState,
  type WaitToolResult,
} from "../src/wait.js";

function fakeHost(options: {
  entries?: DshSubagentEntry[];
  get?: (id: string) => DshSubagentEntry | null;
  noService?: boolean;
  listDescendants?: (root: string) => readonly { id?: string; name?: string; path?: string }[];
  ledger?: SettlementLedger;
  isPhroniaSession?: (sessionId: string, cwd?: string | null) => boolean;
} = {}) {
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const dispose = vi.fn();
  const list = vi.fn(() => options.entries ?? []);
  const listDescendants = options.listDescendants
    ? vi.fn(options.listDescendants)
    : undefined;
  const on = vi.fn((event: string, handler: (payload: unknown) => unknown) => {
    handlers.set(event, handler);
    return dispose;
  });
  const subagents = options.noService
    ? undefined
    : {
        list,
        ...(listDescendants ? { listDescendants } : {}),
        ...(options.get ? { get: options.get } : {}),
      };
  const host = {
    on,
    ...(subagents ? { subagents } : {}),
    logger: { warn: vi.fn() },
  };
  const wait = createWaitTool(host, resolveConfig(undefined), {
    on,
    ...(subagents ? { subagents } : {}),
    ...(options.ledger ? { ledger: options.ledger } : {}),
    ...(options.isPhroniaSession ? { isPhroniaSession: options.isPhroniaSession } : {}),
  });
  return { host, handlers, dispose, list, listDescendants, wait };
}

async function settle(
  wait: ReturnType<typeof fakeHost>["wait"],
  handlers: Map<string, (payload: unknown) => unknown>,
  input: Record<string, unknown>,
  context: Record<string, unknown>,
  event: Record<string, unknown>,
): Promise<WaitToolResult> {
  const promise = wait.definition.execute(input, context) as Promise<WaitToolResult>;
  await new Promise((resolve) => setTimeout(resolve, 0));
  handlers.get("subagent/end")?.(event);
  return promise;
}

describe("phronia_wait", () => {
  it("returns the no-project reason before touching the ledger", async () => {
    const { wait } = fakeHost({ isPhroniaSession: () => false });
    const result = (await wait.definition.execute(
      { subagent_id: "child-1" },
      { agent: { session: { header: { id: "parent-1", cwd: "/tmp" } } } },
    )) as WaitToolResult;
    expect(result).toMatchObject({ state: "unknown" });
    expect(result.reason).toContain(".phronia");
  });

  it("registers an event-driven tool with the official definition shape", () => {
    const { wait } = fakeHost();
    expect(wait.definition.name).toBe("phronia_wait");
    expect(wait.definition.parameters).toMatchObject({
      properties: { subagent_id: { type: "string" } },
    });
    expect(wait.definition.output.schema).toMatchObject({
      required: ["subagentId", "state"],
    });
    expect(wait.definition.execute).toBeTypeOf("function");
    expect(wait.definition.timeoutMs).toBeGreaterThan(0);
    expect(wait.definition).not.toHaveProperty("handler");
    expect(wait.definition).not.toHaveProperty("inputSchema");
  });

  const cases: { reason: string; state: WaitState }[] = [
    { reason: "completed", state: "completed" },
    { reason: "error", state: "failed" },
    { reason: "aborted", state: "aborted" },
    { reason: "refusal", state: "refused" },
    { reason: "max-tokens", state: "max-tokens" },
    { reason: "something-else", state: "unknown" },
  ];

  for (const { reason, state } of cases) {
    it(`settles ${state} from subagent/end`, async () => {
      const { handlers, wait } = fakeHost({ entries: [{ id: "child-1", name: "impl-1" }] });
      const result = await settle(
        wait,
        handlers,
        { name: "impl-1" },
        { sessionId: "parent" },
        { childId: "child-1", parentSessionId: "parent", reason },
      );
      expect(result.state).toBe(state);
      expect(result.subagentId).toBe("child-1");
      if (state !== "completed") expect(result.reason).toBe(reason);
    });
  }

  it("resolves a name to a session id through the catalog", async () => {
    const { handlers, wait } = fakeHost({
      entries: [{ id: "sess-1", name: "impl-1", parentSessionId: "parent" }],
    });
    const result = await settle(
      wait,
      handlers,
      { name: "impl-1" },
      { sessionId: "parent" },
      { childId: "sess-1", parentSessionId: "parent", reason: "completed" },
    );
    expect(result).toMatchObject({ subagentId: "sess-1", state: "completed" });
  });

  it("fails closed on an ambiguous stale name", async () => {
    const { wait } = fakeHost({
      entries: [
        { id: "sess-1", name: "impl-1" },
        { id: "sess-2", name: "impl-1" },
      ],
    });
    const result = (await wait.definition.execute(
      { name: "impl-1" },
      { sessionId: "parent" },
    )) as WaitToolResult;
    expect(result).toMatchObject({ state: "unknown" });
    expect(result.reason).toContain("ambiguous");
  });

  it("ignores a settlement from a different parent session", async () => {
    const { handlers, wait } = fakeHost({ entries: [{ id: "child-1" }] });
    const promise = wait.definition.execute(
      { subagent_id: "child-1" },
      { sessionId: "parent" },
    ) as Promise<WaitToolResult>;
    await new Promise((resolve) => setTimeout(resolve, 0));
    handlers.get("subagent/end")?.({
      childId: "child-1",
      parentSessionId: "other",
      reason: "error",
    });
    handlers.get("subagent/end")?.({
      childId: "child-1",
      parentSessionId: "parent",
      reason: "completed",
    });
    await expect(promise).resolves.toMatchObject({
      subagentId: "child-1",
      state: "completed",
    });
  });

  it("returns aborted on cancellation and disposes the listener", async () => {
    const { handlers, wait, dispose } = fakeHost({ entries: [{ id: "child-1" }] });
    const controller = new AbortController();
    const promise = wait.definition.execute(
      { subagent_id: "child-1" },
      { sessionId: "parent", signal: controller.signal },
    ) as Promise<WaitToolResult>;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handlers.has("subagent/end")).toBe(true);
    controller.abort();
    await expect(promise).resolves.toMatchObject({ state: "aborted" });
    expect(dispose).toHaveBeenCalled();
    expect(wait.pending()).toBe(0);
  });

  it("disposes every in-flight listener on unload", async () => {
    const { wait } = fakeHost({ entries: [{ id: "child-1" }] });
    const promise = wait.definition.execute(
      { subagent_id: "child-1" },
      { sessionId: "parent" },
    ) as Promise<WaitToolResult>;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(wait.pending()).toBe(1);
    wait.disposeAll();
    await expect(promise).resolves.toMatchObject({
      state: "aborted",
      reason: "wait disposed",
    });
    expect(wait.pending()).toBe(0);
  });

  it("does not poll or list repeatedly", async () => {
    const { handlers, wait, list } = fakeHost({ entries: [{ id: "child-1" }] });
    await settle(
      wait,
      handlers,
      { name: "child-1" },
      { sessionId: "parent" },
      { childId: "child-1", parentSessionId: "parent", reason: "completed" },
    );
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("uses a name-only catalog entry only when it is unique", async () => {
    const { handlers, wait } = fakeHost({ entries: [{ name: "only-name" }] });
    const result = await settle(
      wait,
      handlers,
      { name: "only-name" },
      { sessionId: "parent" },
      { childId: "only-name", parentSessionId: "parent", reason: "completed" },
    );
    expect(result.subagentId).toBe("only-name");
  });

  it("accepts a session id without the subagent catalog", async () => {
    const { handlers, wait } = fakeHost({ noService: true });
    const result = await settle(
      wait,
      handlers,
      { subagent_id: "sess-1" },
      { sessionId: "parent" },
      { id: "sess-1", parentSessionId: "parent", stopReason: "completed" },
    );
    expect(result).toMatchObject({ subagentId: "sess-1", state: "completed" });
  });

  it("rejects a name with a clear reason without the subagent catalog", async () => {
    const { wait } = fakeHost({ noService: true });
    const result = (await wait.definition.execute(
      { name: "impl-1" },
      { sessionId: "parent" },
    )) as WaitToolResult;
    expect(result).toMatchObject({ state: "unknown" });
    expect(result.reason).toContain("subagent catalog");
  });

  it("prefers the official SubagentRunEndInfo fields", async () => {
    const { handlers, wait } = fakeHost({ noService: true });
    const result = await settle(
      wait,
      handlers,
      { subagent_id: "sess-1" },
      { sessionId: "parent" },
      {
        id: "sess-1",
        parentSessionId: "parent",
        stopReason: "max_tokens",
        reportPath: "/tmp/report.md",
      },
    );
    expect(result).toMatchObject({
      subagentId: "sess-1",
      state: "max-tokens",
      reportPath: "/tmp/report.md",
    });
  });

  it("returns a late settlement from the ledger without subscribing", async () => {
    const ledger = new SettlementLedger();
    ledger.recordDispatch({
      childId: "child-1",
      parentSessionId: "parent",
      name: "impl-1",
    });
    ledger.recordEnd({
      id: "child-1",
      parentSessionId: "parent",
      stopReason: "completed",
    });
    const { handlers, wait } = fakeHost({ noService: true, ledger });
    const result = (await wait.definition.execute(
      { subagent_id: "child-1" },
      { sessionId: "parent" },
    )) as WaitToolResult;
    expect(result).toMatchObject({
      subagentId: "child-1",
      state: "completed",
      source: "ledger",
    });
    expect(handlers.has("subagent/end")).toBe(false);
    expect(wait.pending()).toBe(0);
  });

  it("replays a late non-success settlement from the ledger", async () => {
    const ledger = new SettlementLedger();
    ledger.recordDispatch({
      childId: "child-2",
      parentSessionId: "parent",
      name: "impl-2",
    });
    ledger.recordEnd({
      id: "child-2",
      parentSessionId: "parent",
      stopReason: "error",
    });
    const { wait } = fakeHost({ noService: true, ledger });
    const result = (await wait.definition.execute(
      { subagent_id: "child-2" },
      { sessionId: "parent" },
    )) as WaitToolResult;
    expect(result).toMatchObject({
      subagentId: "child-2",
      state: "failed",
      reason: "error",
      source: "ledger",
    });
  });

  it("resolves a name through the ledger dispatch map", async () => {
    const ledger = new SettlementLedger();
    ledger.recordDispatch({
      childId: "child-1",
      parentSessionId: "parent",
      name: "phronia-agent-implement",
    });
    ledger.recordEnd({
      id: "child-1",
      parentSessionId: "parent",
      stopReason: "completed",
    });
    const { wait } = fakeHost({ noService: true, ledger });
    const result = (await wait.definition.execute(
      { name: "phronia-agent-implement" },
      { sessionId: "parent" },
    )) as WaitToolResult;
    expect(result).toMatchObject({
      subagentId: "child-1",
      state: "completed",
      source: "ledger",
    });
  });

  it("fails closed on a cross-parent child id without waiting", async () => {
    const ledger = new SettlementLedger();
    ledger.recordDispatch({
      childId: "child-1",
      parentSessionId: "parent-1",
      name: "impl-1",
    });
    ledger.recordEnd({
      id: "child-1",
      parentSessionId: "parent-1",
      stopReason: "completed",
    });
    const { wait } = fakeHost({ noService: true, ledger });
    const result = (await wait.definition.execute(
      { subagent_id: "child-1" },
      { sessionId: "parent-2" },
    )) as WaitToolResult;
    expect(result).toMatchObject({ subagentId: "child-1", state: "unknown" });
    expect(result.reason).toContain("different parent");
    expect(wait.pending()).toBe(0);
  });

  it("fails closed on an unknown child id proven by the parent catalog", async () => {
    const { wait, listDescendants } = fakeHost({
      listDescendants: () => [{ id: "someone-else", name: "other" }],
    });
    const result = (await wait.definition.execute(
      { subagent_id: "missing-child" },
      { sessionId: "parent" },
    )) as WaitToolResult;
    expect(result).toMatchObject({
      subagentId: "missing-child",
      state: "unknown",
      source: "unknown",
    });
    expect(result.reason).toContain("no subagent with id");
    expect(listDescendants).toHaveBeenCalledTimes(1);
    expect(wait.pending()).toBe(0);
  });

  it("fails closed on an unknown name proven by the parent catalog", async () => {
    const { wait } = fakeHost({ listDescendants: () => [] });
    const result = (await wait.definition.execute(
      { name: "missing-name" },
      { sessionId: "parent" },
    )) as WaitToolResult;
    expect(result).toMatchObject({ state: "unknown", source: "unknown" });
    expect(result.reason).toContain("no subagent named");
  });

});
