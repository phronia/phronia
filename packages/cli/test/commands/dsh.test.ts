import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostEvidencePath } from "@phronia/core";
import {
  collectDshCheckReport,
  collectDshStatusReport,
  discoverDshProfiles,
  dshPluginUpdateHint,
  fetchLatestDshPluginVersion,
  handleDshInit,
  installDshPlugin,
  runDshCheckCommand,
  runDshStatusCommand,
  uninstallDshPlugin,
  updateDshPlugin,
  type DshRunner,
  type DshVersionFetcher,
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

interface ProfileFixture {
  deps: Record<string, string>;
  installedVersion?: string;
}

/** Build a throwaway `$DSH_HOME` so tests never read the real ~/.dsh. */
function writeDshHome(
  home: string,
  profiles: Record<string, ProfileFixture>,
): void {
  for (const [name, fixture] of Object.entries(profiles)) {
    const dir = path.join(home, ".dsh", "profiles", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: `dsh-profile-${name}`,
        private: true,
        dependencies: fixture.deps,
      }),
    );
    if (fixture.installedVersion) {
      const pluginDir = path.join(dir, "node_modules", "@phronia", "dsh");
      fs.mkdirSync(pluginDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginDir, "package.json"),
        JSON.stringify({
          name: "@phronia/dsh",
          version: fixture.installedVersion,
        }),
      );
    }
  }
}

function versionFetcher(version: string | null): DshVersionFetcher {
  return async () =>
    new Response(JSON.stringify(version === null ? {} : { version }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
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

  it("fails with guidance and never spawns when no profile declares the plugin", () => {
    const fake = fakeRunner();
    const err = vi.fn();
    const result = installDshPlugin({
      cwd: root,
      profiles: [],
      homeDir: root,
      runner: fake.runner,
      err,
    });
    expect(result.ok).toBe(false);
    expect(fake.calls).toHaveLength(0);
    expect(err.mock.calls[0][0]).toContain("--profile");
    expect(err.mock.calls[0][0]).toContain("--all");
  });

  it("installs into every Phronia-enabled profile when no --profile is given", () => {
    writeDshHome(root, {
      web: { deps: { "@phronia/dsh": "^2612.2.3" } },
      headless: { deps: { "@phronia/dsh": "^2612.2.3" } },
      desktop: { deps: { "dsh-context": "^0.90.0" } },
    });
    const fake = fakeRunner();
    const result = installDshPlugin({
      cwd: root,
      profiles: [],
      homeDir: root,
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(result.actions.map((action) => action.profile)).toEqual([
      "headless",
      "web",
    ]);
  });

  it("covers every discovered profile with --all", () => {
    writeDshHome(root, {
      web: { deps: { "@phronia/dsh": "^2612.2.3" } },
      desktop: { deps: { "dsh-context": "^0.90.0" } },
    });
    const fake = fakeRunner();
    const result = installDshPlugin({
      cwd: root,
      profiles: [],
      all: true,
      homeDir: root,
      dryRun: true,
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(result.actions.map((action) => action.profile)).toEqual([
      "desktop",
      "web",
    ]);
    expect(fake.calls).toHaveLength(0);
  });

  it("rejects --all together with --profile", () => {
    const err = vi.fn();
    const result = installDshPlugin({
      cwd: root,
      profiles: ["web"],
      all: true,
      homeDir: root,
      runner: fakeRunner().runner,
      err,
    });
    expect(result.ok).toBe(false);
    expect(err.mock.calls[0][0]).toContain("cannot be combined");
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
    const updateCalls = fake.calls.filter(
      (call) => call.args[0] === "plugin" && call.args[3] === "update",
    );
    expect(updateCalls.map((call) => call.args[4])).toEqual([
      "--latest",
      "--latest",
    ]);
    expect(fake.installed()).toBe(true);
  });

  it("updates every Phronia-enabled profile when no --profile is given", () => {
    writeDshHome(root, {
      web: { deps: { "@phronia/dsh": "^2612.2.3" }, installedVersion: "2612.2.3" },
      headless: { deps: { "@phronia/dsh": "^2612.2.3" } },
      desktop: { deps: { "dsh-context": "^0.90.0" } },
    });
    const fake = fakeRunner({ installed: true });
    const result = updateDshPlugin({
      cwd: root,
      profiles: [],
      homeDir: root,
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(result.actions.map((action) => action.profile)).toEqual([
      "headless",
      "web",
    ]);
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
      homeDir: root,
      runner: fakeRunner().runner,
      err,
    });
    expect(noProfile.ok).toBe(false);
    expect(err.mock.calls[0][0]).toContain("@phronia/dsh");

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
      homeDir: root,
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
    const report = collectDshStatusReport({ cwd: root, probe: false, homeDir: root });
    expect(report.schemaDrift).toMatchObject({ drift: true });
    expect(report.schemaDrift.reason).toContain("dsh@v1");
    const session = report.features.find(
      (feature) => feature.id === "context.sessionStart",
    );
    expect(session).toMatchObject({ available: false });
    expect(session?.reason).toContain("does not match");
  });

  it("reports an absent plugin with the install command", () => {
    const report = collectDshStatusReport({ cwd: root, probe: false, homeDir: root });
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
      homeDir: root,
      runner: fakeRunner().runner,
      out: (line) => out.push(line),
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("\n")) as {
      evidence: { present: boolean };
    };
    expect(parsed.evidence.present).toBe(true);
  });

  it("treats dsh@unknown evidence as capabilities, not schema drift", () => {
    writeEvidence(root, "dsh@unknown", new Date().toISOString());
    writeManifest(root, "dsh@v2");
    const report = collectDshStatusReport({
      cwd: root,
      probe: false,
      homeDir: root,
    });
    expect(report.schemaDrift).toEqual({ drift: false });
    expect(report.evidence.adapterUnknown).toBe(true);
    const byId = new Map(report.features.map((feature) => [feature.id, feature]));
    expect(byId.get("context.sessionStart")).toMatchObject({ available: true });
    expect(byId.get("context.workflowState")).toMatchObject({ available: true });
    expect(byId.get("context.shellIdentity")).toMatchObject({ available: true });
  });

  it("still reports drift for a known, different adapter", () => {
    writeEvidence(root, "dsh@v1", new Date().toISOString());
    writeManifest(root, "dsh@v2");
    const report = collectDshStatusReport({
      cwd: root,
      probe: false,
      homeDir: root,
    });
    expect(report.schemaDrift).toMatchObject({ drift: true });
    expect(report.evidence.adapterUnknown).toBe(false);
    const session = report.features.find(
      (feature) => feature.id === "context.sessionStart",
    );
    expect(session).toMatchObject({ available: false });
  });

  it("reminds on update only when the evidence plugin is older", () => {
    writeEvidence(root, "dsh@v2", new Date().toISOString(), "2610.1.0");
    const hint = dshPluginUpdateHint(root, "2611.11.1");
    expect(hint).toContain("2610.1.0");
    expect(hint).toContain("phronia dsh update");
    expect(dshPluginUpdateHint(root, "2610.1.0")).toBeNull();
  });
});

describe("dsh profile discovery", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-home-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("finds declared profiles, their spec, and the installed version", () => {
    writeDshHome(root, {
      web: {
        deps: { "@phronia/dsh": "^2612.2.3" },
        installedVersion: "2612.2.3",
      },
      desktop: { deps: { "dsh-context": "^0.90.0" } },
    });

    const profiles = discoverDshProfiles({ homeDir: root });
    expect(profiles.map((profile) => profile.profile)).toEqual([
      "desktop",
      "web",
    ]);
    expect(profiles[1]).toMatchObject({
      declared: true,
      spec: "^2612.2.3",
      installedVersion: "2612.2.3",
    });
    expect(profiles[0]).toMatchObject({
      declared: false,
      spec: null,
      installedVersion: null,
    });
  });

  it("honors DSH_HOME and skips invalid manifests", () => {
    const custom = path.join(root, "custom-home");
    writeDshHome(custom, {
      headless: { deps: { "@phronia/dsh": "^2612.2.3" } },
    });
    fs.mkdirSync(path.join(custom, ".dsh", "profiles", "broken"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(custom, ".dsh", "profiles", "broken", "package.json"),
      "{not json",
    );

    const profiles = discoverDshProfiles({
      homeDir: root,
      env: { DSH_HOME: path.join(custom, ".dsh") },
    });
    expect(profiles.map((profile) => profile.profile)).toEqual(["headless"]);
  });

  it("returns an empty list when the dsh home is missing", () => {
    expect(discoverDshProfiles({ homeDir: root })).toEqual([]);
  });
});

describe("dsh plugin version lookup", () => {
  it("returns the version from the registry", async () => {
    const urls: string[] = [];
    const fetcher: DshVersionFetcher = async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ version: "2612.3.1" }), {
        status: 200,
      });
    };
    await expect(fetchLatestDshPluginVersion({ fetcher })).resolves.toBe(
      "2612.3.1",
    );
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("registry.npmjs.org");
  });

  it("falls back to the mirror when the first registry fails", async () => {
    const urls: string[] = [];
    const fetcher: DshVersionFetcher = async (url) => {
      urls.push(url);
      if (urls.length === 1) throw new Error("offline");
      return new Response(JSON.stringify({ version: "2612.3.1" }), {
        status: 200,
      });
    };
    await expect(fetchLatestDshPluginVersion({ fetcher })).resolves.toBe(
      "2612.3.1",
    );
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("npmmirror");
  });

  it("returns null when every registry fails", async () => {
    const fetcher: DshVersionFetcher = async () => {
      throw new Error("offline");
    };
    await expect(fetchLatestDshPluginVersion({ fetcher })).resolves.toBeNull();
  });
});

describe("phronia dsh check", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-check-"));
    writeDshHome(root, {
      web: {
        deps: { "@phronia/dsh": "^2612.2.3" },
        installedVersion: "2612.2.3",
      },
      headless: {
        deps: { "@phronia/dsh": "^2612.3.1" },
        installedVersion: "2612.3.1",
      },
      desktop: { deps: { "dsh-context": "^0.90.0" } },
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports outdated and current profiles and exits 1", async () => {
    const report = await collectDshCheckReport({
      homeDir: root,
      fetcher: versionFetcher("2612.3.1"),
    });
    expect(report?.latestVersion).toBe("2612.3.1");
    expect(report?.profiles).toEqual([
      {
        profile: "headless",
        management: "cli",
        installedVersion: "2612.3.1",
        latestVersion: "2612.3.1",
        status: "current",
      },
      {
        profile: "web",
        management: "cli",
        installedVersion: "2612.2.3",
        latestVersion: "2612.3.1",
        status: "outdated",
      },
    ]);

    const code = await runDshCheckCommand({
      homeDir: root,
      fetcher: versionFetcher("2612.3.1"),
      out: vi.fn(),
    });
    expect(code).toBe(1);
  });

  it("exits 0 when every target is current, including with --all", async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-current-"));
    try {
      writeDshHome(fresh, {
        web: {
          deps: { "@phronia/dsh": "^2612.3.1" },
          installedVersion: "2612.3.1",
        },
        desktop: { deps: { "dsh-context": "^0.90.0" } },
      });
      const code = await runDshCheckCommand({
        homeDir: fresh,
        all: true,
        fetcher: versionFetcher("2612.3.1"),
        out: vi.fn(),
      });
      expect(code).toBe(0);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });

  it("degrades to unknown when the registry is unreachable", async () => {
    const report = await collectDshCheckReport({
      homeDir: root,
      fetcher: async () => {
        throw new Error("offline");
      },
    });
    expect(report?.latestVersion).toBeNull();
    expect(report?.profiles.map((entry) => entry.status)).toEqual([
      "unknown",
      "unknown",
    ]);
    const code = await runDshCheckCommand({
      homeDir: root,
      fetcher: async () => {
        throw new Error("offline");
      },
      out: vi.fn(),
    });
    expect(code).toBe(0);
  });

  it("reports a declared profile with no installed copy", async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-empty-"));
    try {
      writeDshHome(empty, { web: { deps: { "@phronia/dsh": "^2612.3.1" } } });
      const report = await collectDshCheckReport({
        homeDir: empty,
        fetcher: versionFetcher("2612.3.1"),
      });
      expect(report?.profiles[0]).toMatchObject({
        profile: "web",
        installedVersion: null,
        status: "not-installed",
      });
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it("emits machine-readable JSON", async () => {
    const out: string[] = [];
    const code = await runDshCheckCommand({
      homeDir: root,
      json: true,
      fetcher: versionFetcher("2612.3.1"),
      out: (line) => out.push(line),
    });
    expect(code).toBe(1);
    const parsed = JSON.parse(out.join("\n")) as {
      profiles: { profile: string; status: string }[];
    };
    expect(parsed.profiles.map((entry) => entry.status)).toEqual([
      "current",
      "outdated",
    ]);
  });

  it("checks a single explicit profile", async () => {
    const report = await collectDshCheckReport({
      homeDir: root,
      profiles: ["web"],
      fetcher: versionFetcher("2612.3.1"),
    });
    expect(report?.profiles.map((entry) => entry.profile)).toEqual(["web"]);
  });
});

describe("dsh app-managed desktop profile", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-desktop-"));
    writeDshHome(root, {
      desktop: {
        deps: { "@phronia/dsh": "^2612.3.1" },
        installedVersion: "2612.3.1",
      },
      web: {
        deps: { "@phronia/dsh": "^2612.2.3" },
        installedVersion: "2612.2.3",
      },
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("skips desktop during a bulk update without spawning it", () => {
    const fake = fakeRunner({ installed: true });
    const result = updateDshPlugin({
      cwd: root,
      profiles: [],
      homeDir: root,
      runner: fake.runner,
      out: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(result.actions).toEqual([
      { profile: "desktop", action: "update", ok: true, skipped: "app-managed" },
      { profile: "web", action: "update", ok: true },
    ]);
    expect(fake.calls.some((call) => call.args.includes("desktop"))).toBe(false);
  });

  it("rejects an explicit desktop target without spawning", () => {
    const fake = fakeRunner({ installed: true });
    const err = vi.fn();
    const result = updateDshPlugin({
      cwd: root,
      profiles: ["desktop"],
      homeDir: root,
      runner: fake.runner,
      out: vi.fn(),
      err,
    });
    expect(result.ok).toBe(false);
    expect(result.actions[0]).toMatchObject({
      profile: "desktop",
      ok: false,
    });
    expect(result.actions[0]?.error).toContain("Plugins");
    expect(fake.calls).toEqual([]);
    expect(err).toHaveBeenCalled();
  });

  it("shows desktop as skipped in install --all --dry-run", () => {
    const fake = fakeRunner();
    const out: string[] = [];
    const result = installDshPlugin({
      cwd: root,
      profiles: [],
      all: true,
      homeDir: root,
      dryRun: true,
      runner: fake.runner,
      out: (line) => out.push(line),
    });
    expect(result.ok).toBe(true);
    expect(result.actions).toEqual([
      { profile: "desktop", action: "update", ok: true, skipped: "app-managed" },
      { profile: "web", action: "add", ok: true },
    ]);
    expect(out.join("\n")).toContain("skipped (managed by the desktop app");
    expect(fake.calls).toEqual([]);
  });

  it("labels desktop in status without spawning its list command", () => {
    const fake = fakeRunner({ installed: true });
    const report = collectDshStatusReport({
      cwd: root,
      probe: false,
      homeDir: root,
      runner: fake.runner,
    });
    const desktop = report.host.find((entry) => entry.profile === "desktop");
    expect(desktop).toMatchObject({
      management: "app",
      installed: true,
      installedVersion: "2612.3.1",
    });
    expect(fake.calls.some((call) => call.args.includes("desktop"))).toBe(false);
  });

  it("labels desktop in check JSON", async () => {
    const out: string[] = [];
    const code = await runDshCheckCommand({
      homeDir: root,
      json: true,
      fetcher: versionFetcher("2612.3.1"),
      out: (line) => out.push(line),
    });
    expect(code).toBe(1);
    const parsed = JSON.parse(out.join("\n")) as {
      profiles: { profile: string; management: string; status: string }[];
    };
    expect(parsed.profiles.find((entry) => entry.profile === "desktop")).toMatchObject(
      { management: "app", status: "current" },
    );
  });
});
