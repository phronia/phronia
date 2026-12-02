import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostEvidencePath } from "@phronia/core";
import { collectDoctorReport } from "../../src/commands/doctor.js";

function writeEvidence(
  root: string,
  options: { adapterId?: string; at?: string; raw?: string } = {},
): void {
  const target = hostEvidencePath(root, "dsh");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (options.raw !== undefined) {
    fs.writeFileSync(target, options.raw);
    return;
  }
  fs.writeFileSync(
    target,
    JSON.stringify({
      schemaVersion: 1,
      platform: "dsh",
      adapterId: options.adapterId ?? "dsh@v2",
      harnessVersion: "0.2.2",
      projectRoot: root,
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
      at: options.at ?? new Date().toISOString(),
    }),
  );
}

function writeManifest(root: string, adapterId: string): void {
  fs.writeFileSync(
    path.join(root, ".phronia", "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      phroniaVersion: "2611.11.1",
      generatedAt: "2026-12-02T00:00:00.000Z",
      platforms: {
        dsh: {
          adapterId,
          harnessVersion: "0.2.2",
          harnessVersionSource: "manifest",
          confidence: "medium",
          shimVersion: "2611.11.1",
          status: "ok",
          detectedAt: "2026-12-02T00:00:00.000Z",
        },
      },
    }),
  );
}

describe("doctor dsh plugin evidence", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-doctor-dsh-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports plugin absence with an actionable reason", () => {
    const platform = collectDoctorReport({
      cwd: root,
      platform: "dsh",
      probe: false,
    }).platforms[0];
    expect(platform?.plugin.present).toBe(false);
    const session = platform?.features.find(
      (feature) => feature.id === "context.sessionStart",
    );
    expect(session).toMatchObject({ available: false });
    expect(session?.reason).toContain("phronia dsh install");
  });

  it("upgrades features from matching evidence and keeps admission inject", () => {
    writeEvidence(root);
    writeManifest(root, "dsh@v2");
    const platform = collectDoctorReport({
      cwd: root,
      platform: "dsh",
      probe: false,
    }).platforms[0];
    expect(platform?.adapter).toMatchObject({
      adapterId: "dsh@v2",
      status: "ok",
    });
    expect(platform?.plugin).toMatchObject({
      present: true,
      pluginId: "@phronia/dsh",
      version: "2611.11.1",
      schemaDrift: false,
    });
    const byId = new Map(
      (platform?.features ?? []).map((feature) => [feature.id, feature]),
    );
    expect(byId.get("context.sessionStart")).toMatchObject({ available: true });
    expect(byId.get("context.workflowState")).toMatchObject({ available: true });
    expect(byId.get("context.shellIdentity")).toMatchObject({ available: true });
    expect(byId.get("context.subagent")).toMatchObject({ available: false });
    expect(platform?.dispatchAdmission).toMatchObject({
      hookPolicy: "inject",
      canBlock: false,
    });
  });

  it("reports an adapter mismatch as schema-drift", () => {
    writeEvidence(root, { adapterId: "dsh@v1" });
    writeManifest(root, "dsh@v2");
    const platform = collectDoctorReport({
      cwd: root,
      platform: "dsh",
      probe: false,
    }).platforms[0];
    expect(platform?.adapter.status).toBe("schema-drift");
    expect(platform?.adapter.reason).toContain("dsh@v1");
    expect(platform?.plugin.schemaDrift).toBe(true);
    expect(platform?.plugin.reason).toContain("expected dsh@v2");
  });

  it("reports stale evidence without discarding it", () => {
    writeEvidence(root, { at: "2026-01-01T00:00:00.000Z" });
    writeManifest(root, "dsh@v2");
    const platform = collectDoctorReport({
      cwd: root,
      platform: "dsh",
      probe: false,
    }).platforms[0];
    expect(platform?.plugin).toMatchObject({
      present: true,
      stale: true,
      schemaDrift: false,
    });
    expect(platform?.plugin.ageMs).toBeGreaterThan(0);
  });

  it("treats malformed evidence as absent instead of crashing", () => {
    writeEvidence(root, { raw: "{not-json" });
    const platform = collectDoctorReport({
      cwd: root,
      platform: "dsh",
      probe: false,
    }).platforms[0];
    expect(platform?.plugin.present).toBe(false);
  });
});
