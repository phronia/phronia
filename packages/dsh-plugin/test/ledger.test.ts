import { describe, expect, it } from "vitest";
import { SettlementLedger, settlementStateOf } from "../src/ledger.js";

describe("settlement state mapping", () => {
  const cases = [
    { payload: { stopReason: "completed" }, state: "completed" },
    { payload: { stopReason: "error" }, state: "failed" },
    { payload: { stopReason: "aborted" }, state: "aborted" },
    { payload: { stopReason: "refusal" }, state: "refused" },
    { payload: { stopReason: "max-tokens" }, state: "max-tokens" },
    { payload: { stopReason: "something-new" }, state: "unknown" },
  ] as const;

  for (const { payload, state } of cases) {
    it(`maps ${JSON.stringify(payload)} to ${state}`, () => {
      expect(settlementStateOf(payload)).toBe(state);
    });
  }

  it("never treats an unknown reason as completed", () => {
    expect(settlementStateOf({ reason: "mystery" })).toBe("unknown");
  });
});

describe("SettlementLedger", () => {
  it("records a dispatch before settlement and returns the child id", () => {
    const ledger = new SettlementLedger();
    ledger.recordDispatch({
      childId: "child-1",
      parentSessionId: "parent-1",
      name: "phronia-agent-implement",
    });
    expect(ledger.has("child-1")).toBe(true);
    expect(ledger.dispatchOf("child-1")).toMatchObject({
      childId: "child-1",
      parentSessionId: "parent-1",
      name: "phronia-agent-implement",
    });
    expect(ledger.dispatchIdByName("phronia-agent-implement", "parent-1")).toBe(
      "child-1",
    );
    expect(ledger.getById("child-1", "parent-1")).toBeNull();
  });

  it("records the terminal state and supplies the dispatch name", () => {
    const ledger = new SettlementLedger();
    ledger.recordDispatch({
      childId: "child-1",
      parentSessionId: "parent-1",
      name: "phronia-agent-check",
    });
    const settlement = ledger.recordEnd({
      id: "child-1",
      parentSessionId: "parent-1",
      stopReason: "completed",
    });
    expect(settlement).toMatchObject({
      childId: "child-1",
      parentSessionId: "parent-1",
      name: "phronia-agent-check",
      state: "completed",
    });
    expect(ledger.getById("child-1", "parent-1")).toEqual(settlement);
    expect(ledger.getByName("phronia-agent-check", "parent-1")).toEqual(
      settlement,
    );
  });

  it("keeps names parent-scoped and rejects cross-parent lookup", () => {
    const ledger = new SettlementLedger();
    ledger.recordDispatch({
      childId: "child-1",
      parentSessionId: "parent-1",
      name: "same-name",
    });
    ledger.recordEnd({
      id: "child-1",
      parentSessionId: "parent-1",
      stopReason: "completed",
    });
    expect(ledger.getByName("same-name", "parent-2")).toBeNull();
    expect(ledger.getById("child-1", "parent-2")).toBeNull();
    expect(ledger.parentOfName("same-name")).toBe("parent-1");
  });

  it("records non-success terminal states with their reason", () => {
    const ledger = new SettlementLedger();
    const failed = ledger.recordEnd({
      id: "child-2",
      parentSessionId: "parent-1",
      stopReason: "error",
    });
    expect(failed).toMatchObject({ state: "failed", reason: "error" });
    const refused = ledger.recordEnd({
      id: "child-3",
      parentSessionId: "parent-1",
      stopReason: "refusal",
    });
    expect(refused).toMatchObject({ state: "refused", reason: "refusal" });
    const maxTokens = ledger.recordEnd({
      id: "child-4",
      parentSessionId: "parent-1",
      stopReason: "max-tokens",
    });
    expect(maxTokens).toMatchObject({ state: "max-tokens" });
  });

  it("ignores a malformed end payload instead of inventing a child", () => {
    const ledger = new SettlementLedger();
    expect(ledger.recordEnd({ parentSessionId: "parent-1" })).toBeNull();
    expect(ledger.recordEnd("not-a-record")).toBeNull();
    expect(ledger.size()).toBe(0);
  });

  it("bounds memory with an LRU and clears on unload", () => {
    const ledger = new SettlementLedger(2);
    ledger.recordEnd({ id: "a", parentSessionId: "p", stopReason: "completed" });
    ledger.recordEnd({ id: "b", parentSessionId: "p", stopReason: "completed" });
    ledger.recordEnd({ id: "c", parentSessionId: "p", stopReason: "completed" });
    expect(ledger.size()).toBe(2);
    expect(ledger.getById("a", "p")).toBeNull();
    expect(ledger.getById("c", "p")).not.toBeNull();
    ledger.clear();
    expect(ledger.size()).toBe(0);
    expect(ledger.has("c")).toBe(false);
  });
});
