import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HOST_EVIDENCE_SCHEMA_VERSION,
  HOST_EVIDENCE_STALE_MS,
  hostEvidenceAgeMs,
  hostEvidenceContextCompatible,
  hostEvidencePath,
  isHostEvidenceStale,
  readHostEvidence,
  type RuntimeHostEvidence,
} from "../../src/platform/evidence.js";
import {
  CAPABILITIES,
  DSH_UNKNOWN_ADAPTER_ID,
  capabilitiesFor,
  isUnknownDshAdapterId,
  resolveCapabilities,
} from "../../src/platform/capabilities.js";
import { featureStatus } from "../../src/platform/features.js";

function evidence(
  overrides: Partial<RuntimeHostEvidence> = {},
): RuntimeHostEvidence {
  return {
    schemaVersion: HOST_EVIDENCE_SCHEMA_VERSION,
    platform: "dsh",
    adapterId: "dsh@v2",
    harnessVersion: "0.2.2",
    projectRoot: "/project",
    plugin: {
      id: "@phronia/dsh",
      version: "2611.11.1",
      apiVersion: "1",
      contextSchemaVersion: 1,
    },
    events: ["agent/pre-step", "shell/env"],
    capabilities: {
      sessionStart: true,
      workflowState: true,
      subagentContext: false,
      dispatchAdmission: "inject",
      shellIdentity: true,
      wait: false,
      commands: false,
      subagentBackground: "unknown",
    },
    at: "2026-12-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("runtime host evidence reader", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-evidence-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(value: unknown): void {
    const target = hostEvidencePath(root, "dsh");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value));
  }

  it("reads a valid record", () => {
    write(evidence());
    expect(readHostEvidence(root, "dsh")).toMatchObject({
      platform: "dsh",
      adapterId: "dsh@v2",
      harnessVersion: "0.2.2",
      events: ["agent/pre-step", "shell/env"],
    });
  });

  it("returns null for absent, malformed, or wrong-schema records", () => {
    expect(readHostEvidence(root, "dsh")).toBeNull();
    write({ ...evidence(), schemaVersion: 2 });
    expect(readHostEvidence(root, "dsh")).toBeNull();
    write({ ...evidence(), events: "agent/pre-step" });
    expect(readHostEvidence(root, "dsh")).toBeNull();
    write({ ...evidence(), plugin: { id: "@phronia/dsh" } });
    expect(readHostEvidence(root, "dsh")).toBeNull();
  });

  it("does not read another platform's file", () => {
    write(evidence());
    expect(readHostEvidence(root, "opencode")).toBeNull();
  });

  it("reports age, staleness, and context compatibility", () => {
    const record = evidence({ at: "2026-01-01T00:00:00.000Z" });
    const age = hostEvidenceAgeMs(record, Date.parse("2026-01-02T00:00:00.000Z"));
    expect(age).toBe(24 * 60 * 60 * 1000);
    expect(isHostEvidenceStale(age, HOST_EVIDENCE_STALE_MS)).toBe(false);
    expect(isHostEvidenceStale(HOST_EVIDENCE_STALE_MS + 1)).toBe(true);
    expect(hostEvidenceContextCompatible(record)).toBe(true);
    expect(
      hostEvidenceContextCompatible(
        evidence({
          plugin: {
            id: "@phronia/dsh",
            version: "1",
            apiVersion: "1",
            contextSchemaVersion: 2,
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("runtime capability overlay", () => {
  it("upgrades only the events the plugin proved", () => {
    const profile = resolveCapabilities("dsh", "dsh@v2", evidence());
    expect(profile.behavior.sessionStart).toMatchObject({
      kind: "plugin",
      event: "agent/pre-step",
    });
    expect(profile.behavior.workflowState).toMatchObject({
      kind: "plugin",
      event: "agent/pre-step",
    });
    expect(profile.behavior.shellIdentity).toMatchObject({
      kind: "config",
      detail: "DSH_PHRONIA_CONTEXT_ID",
    });
    expect(profile.behavior.subagentContext.kind).toBe("none");
    expect(profile.hookPolicy).toBe("inject");
  });

  it("never mutates the static fail-closed matrix", () => {
    resolveCapabilities("dsh", "dsh@v2", evidence());
    expect(CAPABILITIES.dsh.behavior.sessionStart.kind).toBe("none");
    expect(CAPABILITIES.dsh.behavior.workflowState.kind).toBe("none");
    expect(CAPABILITIES.dsh.behavior.shellIdentity.kind).toBe("none");
    expect(CAPABILITIES.dsh.hookPolicy).toBe("inject");
  });

  it("does not upgrade without evidence or on an adapter mismatch", () => {
    expect(resolveCapabilities("dsh", "dsh@v2", null)).toEqual(
      capabilitiesFor("dsh", "dsh@v2"),
    );
    const mismatched = resolveCapabilities(
      "dsh",
      "dsh@v1",
      evidence({ adapterId: "dsh@v2" }),
    );
    expect(mismatched.behavior.sessionStart.kind).toBe("none");
  });

  it("applies evidence that claims no adapter identity", () => {
    expect(isUnknownDshAdapterId(DSH_UNKNOWN_ADAPTER_ID)).toBe(true);
    expect(isUnknownDshAdapterId("dsh@v2")).toBe(false);

    const unknown = resolveCapabilities(
      "dsh",
      "dsh@v2",
      evidence({ adapterId: DSH_UNKNOWN_ADAPTER_ID, harnessVersion: null }),
    );
    expect(unknown.behavior.sessionStart).toMatchObject({
      kind: "plugin",
      event: "agent/pre-step",
    });
    expect(unknown.behavior.shellIdentity).toMatchObject({
      kind: "config",
      detail: "DSH_PHRONIA_CONTEXT_ID",
    });

    expect(
      featureStatus("dsh", "context.sessionStart", {
        adapterId: "dsh@v2",
        evidence: evidence({
          adapterId: DSH_UNKNOWN_ADAPTER_ID,
          harnessVersion: null,
        }),
      }),
    ).toEqual({ id: "context.sessionStart", available: true });

    // A known contradiction is still a mismatch, not an absent claim.
    const conflicting = resolveCapabilities(
      "dsh",
      "dsh@v2",
      evidence({ adapterId: "dsh@v1" }),
    );
    expect(conflicting.behavior.sessionStart.kind).toBe("none");
  });

  it("fails closed on an incompatible context schema", () => {
    const incompatible = resolveCapabilities(
      "dsh",
      "dsh@v2",
      evidence({
        plugin: {
          id: "@phronia/dsh",
          version: "1",
          apiVersion: "1",
          contextSchemaVersion: 2,
        },
      }),
    );
    expect(incompatible.behavior.sessionStart.kind).toBe("none");
  });

  it("upgrades dispatch admission only when tools/pre-execute is proven", () => {
    const admitted = resolveCapabilities(
      "dsh",
      "dsh@v2",
      evidence({
        events: ["tools/pre-execute"],
        capabilities: { ...evidence().capabilities, dispatchAdmission: "block" },
      }),
    );
    expect(admitted.behavior.subagentContext).toMatchObject({
      kind: "plugin",
      event: "tools/pre-execute",
    });
    expect(admitted.hookPolicy).toBe("block");

    const ask = resolveCapabilities(
      "dsh",
      "dsh@v2",
      evidence({
        events: ["tools/pre-execute"],
        capabilities: { ...evidence().capabilities, dispatchAdmission: "ask" },
      }),
    );
    expect(ask.hookPolicy).toBe("inject");
  });
});

describe("dsh feature reasons with evidence", () => {
  it("names the missing plugin event and install command", () => {
    const session = featureStatus("dsh", "context.sessionStart");
    expect(session.available).toBe(false);
    expect(session.reason).toContain("requires @phronia/dsh agent/pre-step");
    expect(session.reason).toContain("phronia dsh install");

    const workflow = featureStatus("dsh", "context.workflowState");
    expect(workflow.reason).toContain("requires @phronia/dsh agent/pre-step");

    const shell = featureStatus("dsh", "context.shellIdentity");
    expect(shell.reason).toContain("requires @phronia/dsh shell/env");

    const subagent = featureStatus("dsh", "context.subagent");
    expect(subagent.reason).toContain("requires @phronia/dsh tools/pre-execute");
  });

  it("becomes available once matching evidence is supplied", () => {
    const options = { adapterId: "dsh@v2", evidence: evidence() };
    expect(featureStatus("dsh", "context.sessionStart", options).available).toBe(
      true,
    );
    expect(
      featureStatus("dsh", "context.workflowState", options).available,
    ).toBe(true);
    expect(featureStatus("dsh", "context.shellIdentity", options).available).toBe(
      true,
    );
    expect(featureStatus("dsh", "context.subagent", options).available).toBe(
      false,
    );
  });

  it("keeps other platforms' reasons unchanged", () => {
    const status = featureStatus("kilo", "context.sessionStart");
    expect(status.available).toBe(false);
    expect(status.reason).toContain("sessionStart:");
    expect(status.reason).not.toContain("@phronia/dsh");
  });
});
