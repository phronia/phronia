import { describe, expect, it } from "vitest";
import { PLATFORM_IDS } from "../../src/platform/ids.js";
import {
  CAPABILITIES,
  capabilitiesFor,
  validateCapabilities,
} from "../../src/platform/capabilities.js";
import { featureStatus } from "../../src/platform/features.js";

describe("capability matrix", () => {
  it("covers every platform exactly once", () => {
    expect(Object.keys(CAPABILITIES).sort()).toEqual([...PLATFORM_IDS].sort());
  });

  it("passes invariants", () => {
    expect(validateCapabilities()).toEqual([]);
  });

  it("declares all five behaviours for every platform", () => {
    for (const id of PLATFORM_IDS) {
      expect(Object.keys(CAPABILITIES[id].behavior).sort()).toEqual([
        "agentDefinitions",
        "sessionStart",
        "shellIdentity",
        "subagentContext",
        "workflowState",
      ]);
    }
  });

  it("requires a reason for every none mechanism", () => {
    for (const id of PLATFORM_IDS) {
      const behavior = CAPABILITIES[id].behavior;
      for (const mechanism of Object.values(behavior)) {
        if (mechanism.kind === "none") {
          expect(mechanism.reason.trim().length).toBeGreaterThanOrEqual(10);
        }
      }
    }
  });

  it("derives feature availability from the matrix", () => {
    expect(featureStatus("claude-code", "context.sessionStart").available).toBe(true);
    expect(featureStatus("kilo", "context.sessionStart")).toMatchObject({
      available: false,
    });
    expect(featureStatus("dsh", "rules.gate").available).toBe(true);
    expect(featureStatus("claude-code", "rules.gate").available).toBe(false);
    expect(featureStatus("claude-code", "task.branch").available).toBe(true);
  });

  it("keeps the three distinct loopControl values", () => {
    expect(CAPABILITIES.dsh.loopControl).toBe("full");
    expect(CAPABILITIES["claude-code"].loopControl).toBe("hooks");
    expect(CAPABILITIES.kilo.loopControl).toBe("none");
  });

  it("keeps the v1 profile when no adapter is named", () => {
    const profile = capabilitiesFor("opencode");
    expect(profile.behavior.sessionStart.event).toBe(
      "experimental.chat.messages.transform",
    );
    expect(profile.toolNames.subagent).toContain("task");
    expect(profile.toolNames.edit).toContain("apply_patch");
  });

  it("declares the W0 sub-agent dimensions for every platform", () => {
    for (const id of PLATFORM_IDS) {
      const capabilities = CAPABILITIES[id];
      expect(
        ["unknown", "none", "single", "parallel", "nested"],
        `${id}.subagentExecution`,
      ).toContain(capabilities.subagentExecution);
      expect(
        ["unknown", "none", "inherited", "per-task"],
        `${id}.subagentWorkspace`,
      ).toContain(capabilities.subagentWorkspace);
      expect(
        ["unknown", "none", "shared", "isolated"],
        `${id}.subagentIdentity`,
      ).toContain(capabilities.subagentIdentity);
    }
  });

  it("matches the W0 values for the verified dispatch harnesses", () => {
    expect(CAPABILITIES["claude-code"]).toMatchObject({
      subagentExecution: "nested",
      subagentWorkspace: "per-task",
      subagentIdentity: "shared",
    });
    for (const platform of ["codex", "zcode", "dsh"] as const) {
      expect(CAPABILITIES[platform]).toMatchObject({
        subagentExecution: "parallel",
        subagentWorkspace: "inherited",
        subagentIdentity: "isolated",
      });
    }
  });

  it("keeps dsh's push features closed while declaring native dispatch", () => {
    const dsh = CAPABILITIES.dsh;
    expect(dsh.hookPolicy).toBe("inject");
    expect(dsh.loopControl).toBe("full");
    expect(dsh.behavior.sessionStart.kind).toBe("none");
    expect(dsh.behavior.subagentContext.kind).toBe("none");
    expect(dsh.behavior.workflowState.kind).toBe("none");
    expect(dsh.behavior.shellIdentity.kind).toBe("none");
    expect(dsh.behavior.agentDefinitions).toMatchObject({
      kind: "native",
      detail: "skills",
    });
  });

  it("marks every platform without a sub-agent surface as none/unknown honestly", () => {
    // A `subagentContext: none` platform can still dispatch native sub-agents;
    // it only lacks a push/injection surface. dsh is that case.
    const nativeDispatch = new Set(["claude-code", "codex", "zcode", "dsh"]);
    for (const id of PLATFORM_IDS) {
      const capabilities = CAPABILITIES[id];
      if (nativeDispatch.has(id)) {
        continue;
      }
      if (capabilities.behavior.subagentContext.kind === "none") {
        expect(capabilities.subagentExecution, id).toBe("none");
        expect(capabilities.subagentWorkspace, id).toBe("none");
        expect(capabilities.subagentIdentity, id).toBe("none");
      } else {
        expect(capabilities.subagentExecution, id).toBe("unknown");
        expect(capabilities.subagentWorkspace, id).toBe("unknown");
        expect(capabilities.subagentIdentity, id).toBe("unknown");
      }
    }
  });

  it("gates coordinator.mode on parallel/nested + per-task only", () => {
    expect(featureStatus("claude-code", "coordinator.mode").available).toBe(true);
    for (const platform of ["codex", "zcode", "dsh"] as const) {
      const status = featureStatus(platform, "coordinator.mode");
      expect(status.available).toBe(false);
      expect(status.reason).toContain("subagentWorkspace: inherited");
      expect(status.reason).toContain("multi-session");
    }
    const unknown = featureStatus("cursor", "coordinator.mode");
    expect(unknown.available).toBe(false);
    expect(unknown.reason).toContain("unknown");
    const none = featureStatus("kilo", "coordinator.mode");
    expect(none.available).toBe(false);
    expect(none.reason).toContain("subagentExecution: none");
  });

  it("overrides the opencode v2 profile without touching other platforms", () => {
    const v2 = capabilitiesFor("opencode", "opencode@v2");
    expect(v2.behavior.sessionStart).toMatchObject({
      kind: "plugin",
      event: "session.hook context",
    });
    expect(v2.behavior.shellIdentity).toMatchObject({
      kind: "config",
      detail: "env OPENCODE_SESSION_ID",
    });
    expect(v2.toolNames).toEqual({
      shell: ["shell"],
      subagent: ["subagent"],
      edit: ["write", "edit", "patch"],
    });

    const codex = capabilitiesFor("codex");
    expect(codex.toolNames.shell).toContain("bash");
  });

  it("declares dsh generation overrides without upgrading push behaviour", () => {
    for (const adapterId of ["dsh@v1", "dsh@v2", "dsh@v3"] as const) {
      const profile = capabilitiesFor("dsh", adapterId);
      expect(profile.behavior.sessionStart.kind).toBe("none");
      expect(profile.behavior.subagentContext.kind).toBe("none");
      expect(profile.behavior.workflowState.kind).toBe("none");
      expect(profile.behavior.shellIdentity.kind).toBe("none");
      expect(profile.behavior.agentDefinitions).toMatchObject({
        kind: "native",
        detail: "skills",
      });
      expect(profile.toolNames.subagent).toEqual(["subagent"]);
      expect(profile.hookPolicy).toBe("inject");
      expect(profile.subagentExecution).toBe("parallel");
    }
  });

  it("declares a hookPolicy for every platform", () => {
    for (const id of PLATFORM_IDS) {
      expect(
        ["block", "inject", "unknown"],
        `${id}.hookPolicy`,
      ).toContain(CAPABILITIES[id].hookPolicy);
    }
  });

  it("uses verified hook policies for the four characterized harnesses", () => {
    expect(CAPABILITIES["claude-code"].hookPolicy).toBe("block");
    expect(CAPABILITIES.zcode.hookPolicy).toBe("block");
    expect(CAPABILITIES.opencode.hookPolicy).toBe("block");
    expect(CAPABILITIES.codex.hookPolicy).toBe("inject");
  });

  it("derives hookPolicy from the subagent surface", () => {
    for (const id of PLATFORM_IDS) {
      const capabilities = CAPABILITIES[id];
      const hasSurface = capabilities.behavior.subagentContext.kind !== "none";
      if (!hasSurface) {
        // No subagent surface: the dispatch hook is unreachable, so the
        // fail-safe rendering is inject (never a fake block).
        expect(capabilities.hookPolicy, `${id} (no subagent surface)`).toBe(
          "inject",
        );
        continue;
      }
      if (id === "claude-code" || id === "zcode" || id === "opencode") {
        expect(capabilities.hookPolicy, id).toBe("block");
      } else {
        // codex is verified inject; every other surface is unverified.
        expect(capabilities.hookPolicy, id).toBe(
          id === "codex" ? "inject" : "unknown",
        );
      }
    }
  });

  it("carries hookPolicy through adapter profiles", () => {
    expect(capabilitiesFor("opencode", "opencode@v2").hookPolicy).toBe("block");
    expect(capabilitiesFor("codex", "unknown-adapter").hookPolicy).toBe("inject");
  });
});
