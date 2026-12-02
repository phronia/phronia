import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostEvidencePath } from "@phronia/core";
import {
  collectDshStatusReport,
  dshPluginUpdateHint,
  handleDshInit,
  installDshPlugin,
  runDshStatusCommand,
  uninstallDshPlugin,
  updateDshPlugin,
  type DshRunner,
} from "../../src/commands/dsh.js";

interface Call {
  command: string;
  args: string[];
}

interface FakeRunnerOptions {
  installed?: boolean;
  failAction?: boolean;
  probeError?: string;
}

function fakeRunner(options: FakeRunnerOptions = {}): {
  runner: DshRunner;
  calls: Call[];
  installed: () => boolean;
} {
  const calls: Call[] = [];
  let installed = options.installed ?? false;
  const runner: DshRunner = (command, args) => {
    calls.push({ command, args: [...args] });
    if (args[0] === "--version") {
      return options.probeError
        ? { status: null, stdout: "", stderr: "", error: options.probeError }
        : { status: 0, stdout: "0.2.2", stderr: "" };
    }
    if (args[0] === "plugin" && args[3] === "list") {
      return {
        status: 0,
        stdout: installed ? "@phronia/dsh 2611.11.1" : "",
        stderr: "",
      };
    }
    if (args[0] === "plugin" && (args[3] === "add" || args[3] === "update")) {
      if (options.failAction) {
        return { status: 1, stdout: "", stderr: "install failed" };
      }
      installed = true;
      return { status: 0, stdout: "ok", stderr: "" };
    }
    if (args[0] === "plugin" && args[3] === "remove") {
      if (options.failAction) {
        return { status: 1, stdout: "", stderr: "uninstall failed" };
      }
      installed = false;
      return { status: 0, stdout: "ok", stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  return { runner, calls, installed: () => installed };
}

function writeEvidence(
  root: string,
  adapterId: string,
  at: string,
  pluginVersion = "2611.11.1",
): void {
  const target = hostEvidencePath(root, "dsh");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(
    target,
    JSON.stringify({
      schemaVersion: 1,
      platform: "dsh",
      adapterId,
      harnessVersion: "0.2.2",
      projectRoot: root,
      plugin: {
        id: "@phronia/dsh",
        version: pluginVersion,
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
      at,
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

describe("phronia dsh install", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-cli-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("requires at least one profile and never spawns without one", () => {
    const fake = fakeRunner();
    const err = vi.fn();
    const result = installDshPlugin({
      cwd: root,
      profiles: [],
      runner: fake.runner,
      err,
    });
    expect(result.ok).toBe(false);
    expect(fake.calls).toHaveLength(0);
    expect(err.mock.calls[0][0]).toContain("--profile");
  });

  it("supports --dry-run without touching a profile", () => {
    const fake = fakeRunner();
    const out = vi.fn();
    const result = installDshPlugin({
      cwd: root,
      profiles: ["web"],
      dryRun: true,
      runner: fake.runner,
      out,
    });
    expect(result.ok).toBe(true);
    expect(fake.calls).toHaveLength(0);
    expect(out.mock.calls.map((call) => call[0]).join("\n")).toContain(
      "dsh plugin --profile web add @phronia/dsh",
    );
  });

  it("adds once and updates on the next run (idempotent)", () => {
    const fake = fakeRunner();
    const first = installDshPlugin({
      cwd: root,
      profiles: ["web"],
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(first.ok).toBe(true);
    expect(first.actions).toEqual([{ profile: "web", action: "add", ok: true }]);

    const second = installDshPlugin({
      cwd: root,
      profiles: ["web"],
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(second.ok).toBe(true);
    expect(second.actions).toEqual([
      { profile: "web", action: "update", ok: true },
    ]);
    const actions = fake.calls
      .filter((call) => call.args[0] === "plugin")
      .map((call) => call.args[3])
      .filter((action) => action === "add" || action === "update");
    expect(actions).toEqual(["add", "update"]);
  });

  it("reports a failed profile action", () => {
    const fake = fakeRunner({ failAction: true });
    const err = vi.fn();
    const result = installDshPlugin({
      cwd: root,
      profiles: ["web"],
      runner: fake.runner,
      out: vi.fn(),
      err,
    });
    expect(result.ok).toBe(false);
    expect(result.actions[0]).toMatchObject({
      profile: "web",
      ok: false,
      error: "install failed",
    });
    expect(err).toHaveBeenCalled();
  });

  it("fails clearly when dsh is missing", () => {
    const fake = fakeRunner({ probeError: "spawn dsh ENOENT" });
    const err = vi.fn();
    const result = installDshPlugin({
      cwd: root,
      profiles: ["web"],
      runner: fake.runner,
      err,
    });
    expect(result.ok).toBe(false);
    expect(err.mock.calls[0][0]).toContain("dsh is not available");
  });
});

describe("phronia dsh update and uninstall", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-lifecycle-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("updates each profile and verifies it stays installed", () => {
    const fake = fakeRunner({ installed: true });
    const result = updateDshPlugin({
      cwd: root,
      profiles: ["web", "headless"],
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(result.actions).toEqual([
      { profile: "web", action: "update", ok: true },
      { profile: "headless", action: "update", ok: true },
    ]);
    const actions = fake.calls
      .filter((call) => call.args[0] === "plugin")
      .map((call) => call.args[3])
      .filter((action) => action === "update");
    expect(actions).toEqual(["update", "update"]);
    expect(fake.installed()).toBe(true);
  });

  it("removes from each profile and verifies it is gone", () => {
    const fake = fakeRunner({ installed: true });
    const result = uninstallDshPlugin({
      cwd: root,
      profiles: ["web"],
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(result.actions).toEqual([
      { profile: "web", action: "remove", ok: true },
    ]);
    expect(fake.installed()).toBe(false);
  });

  it("supports --dry-run without spawning a profile action", () => {
    const fake = fakeRunner({ installed: true });
    const result = uninstallDshPlugin({
      cwd: root,
      profiles: ["web"],
      dryRun: true,
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it("requires a profile and reports a failed removal", () => {
    const err = vi.fn();
    const noProfile = uninstallDshPlugin({
      cwd: root,
      profiles: [],
      runner: fakeRunner().runner,
      err,
    });
    expect(noProfile.ok).toBe(false);
    expect(err).toHaveBeenCalledWith("Error: at least one --profile is required.");

    const failed = uninstallDshPlugin({
      cwd: root,
      profiles: ["web"],
      runner: fakeRunner({ installed: true, failAction: true }).runner,
      out: vi.fn(),
      err,
    });
    expect(failed.ok).toBe(false);
    expect(failed.actions[0]).toMatchObject({
      profile: "web",
      action: "remove",
      ok: false,
      error: "uninstall failed",
    });
  });
});

describe("dsh init gate", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-init-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("prints guidance without a profile write when not opted in", () => {
    const fake = fakeRunner();
    const out = vi.fn();
    const result = handleDshInit({
      cwd: root,
      tools: ["dsh"],
      runner: fake.runner,
      out,
    });
    expect(result).toBeNull();
    expect(fake.calls).toHaveLength(0);
    expect(out.mock.calls.map((call) => call[0]).join("\n")).toContain(
      "phronia dsh install --profile web",
    );
  });

  it("installs only with --with-dsh-plugin", () => {
    const fake = fakeRunner();
    const out = vi.fn();
    const result = handleDshInit({
      cwd: root,
      tools: ["dsh"],
      withDshPlugin: true,
      profiles: ["headless"],
      runner: fake.runner,
      out,
    });
    expect(result?.ok).toBe(true);
    expect(fake.calls.some((call) => call.args.includes("headless"))).toBe(true);
  });

  it("does nothing when dsh is not selected", () => {
    const fake = fakeRunner();
    const out = vi.fn();
    const result = handleDshInit({
      cwd: root,
      tools: ["claude-code"],
      withDshPlugin: true,
      runner: fake.runner,
      out,
    });
    expect(result).toBeNull();
    expect(fake.calls).toHaveLength(0);
    expect(out).not.toHaveBeenCalled();
  });
});

describe("phronia dsh status", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-status-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports evidence, adapter, and feature availability", () => {
    writeEvidence(root, "dsh@v2", new Date().toISOString());
    writeManifest(root, "dsh@v2");
    const report = collectDshStatusReport({
      cwd: root,
      probe: false,
      runner: fakeRunner({ installed: true }).runner,
    });
    expect(report.projectRoot).toBe(root);
    expect(report.evidence).toMatchObject({
      present: true,
      pluginId: "@phronia/dsh",
      adapterId: "dsh@v2",
    });
    expect(report.adapter).toMatchObject({
      adapterId: "dsh@v2",
      status: "ok",
      source: "recorded",
    });
    expect(report.schemaDrift).toEqual({ drift: false });
    const byId = new Map(report.features.map((feature) => [feature.id, feature]));
    expect(byId.get("context.sessionStart")).toMatchObject({ available: true });
    expect(byId.get("context.workflowState")).toMatchObject({ available: true });
    expect(byId.get("context.shellIdentity")).toMatchObject({ available: true });
  });

  it("reports schema drift and refuses the capability upgrade", () => {
    writeEvidence(root, "dsh@v1", new Date().toISOString());
    writeManifest(root, "dsh@v2");
    const report = collectDshStatusReport({ cwd: root, probe: false });
    expect(report.schemaDrift).toMatchObject({ drift: true });
    expect(report.schemaDrift.reason).toContain("dsh@v1");
    const session = report.features.find(
      (feature) => feature.id === "context.sessionStart",
    );
    expect(session).toMatchObject({ available: false });
    expect(session?.reason).toContain("does not match");
  });

  it("reports an absent plugin with the install command", () => {
    const report = collectDshStatusReport({ cwd: root, probe: false });
    expect(report.evidence.present).toBe(false);
    const session = report.features.find(
      (feature) => feature.id === "context.sessionStart",
    );
    expect(session?.reason).toContain("phronia dsh install");
  });

  it("emits machine-readable JSON from the command", () => {
    writeEvidence(root, "dsh@v2", new Date().toISOString());
    writeManifest(root, "dsh@v2");
    const out: string[] = [];
    const code = runDshStatusCommand({
      cwd: root,
      json: true,
      probe: false,
      runner: fakeRunner().runner,
      out: (line) => out.push(line),
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("\n")) as {
      evidence: { present: boolean };
    };
    expect(parsed.evidence.present).toBe(true);
  });

  it("reminds on update only when the evidence plugin is older", () => {
    writeEvidence(root, "dsh@v2", new Date().toISOString(), "2610.1.0");
    const hint = dshPluginUpdateHint(root, "2611.11.1");
    expect(hint).toContain("2610.1.0");
    expect(hint).toContain("phronia dsh install");
    expect(dshPluginUpdateHint(root, "2610.1.0")).toBeNull();
  });
});
