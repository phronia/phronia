import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildContextRequest,
  findProjectRoot,
  resolveCli,
  runContextBridge,
  scrubEnv,
  type ExecFileInvocation,
} from "../src/context-bridge.js";

const success = (text = "hello") =>
  JSON.stringify({
    schemaVersion: 1,
    blocks: [{ id: "breadcrumb", text, priority: 0 }],
    session: { key: "dsh_s", task: null, taskStale: false },
    degraded: false,
    diagnostics: [],
  });

describe("context bridge resolution", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-bridge-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
    fs.mkdirSync(path.join(root, "nested", "deeper"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("finds the nearest project root", () => {
    expect(findProjectRoot(path.join(root, "nested", "deeper"), [".phronia"])).toBe(
      root,
    );
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-bare-"));
    try {
      expect(findProjectRoot(bare, [".phronia"])).toBeNull();
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it("prefers an explicit CLI path, then the project bin, then PATH", () => {
    expect(
      resolveCli(root, { cliPath: "/custom/phronia", env: {} }),
    ).toBe("/custom/phronia");
    expect(resolveCli(root, { env: { PHRONIA_CLI_PATH: "/env/phronia" } })).toBe(
      "/env/phronia",
    );
    const bin = path.join(root, "node_modules", ".bin", "phronia");
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, "");
    expect(resolveCli(root, { env: {} })).toBe(bin);
    expect(resolveCli(root, { env: {}, fileExists: () => false })).toBe(
      "phronia",
    );
  });

  it("scrubs identity overrides and secrets but keeps a dsh session fallback", () => {
    const scrubbed = scrubEnv({
      PATH: "/bin",
      DSH_SESSION_ID: "native",
      DSH_PHRONIA_CONTEXT_ID: "override",
      DSH_SHELL: "1",
      PHRONIA_CONTEXT_ID: "override",
      TRELLIS_CONTEXT_ID: "override",
      GITHUB_TOKEN: "secret",
      AWS_SECRET_ACCESS_KEY: "secret",
      SOME_API_KEY: "secret",
      NORMAL: "kept",
    });
    expect(scrubbed).toMatchObject({
      PATH: "/bin",
      DSH_SESSION_ID: "native",
      NORMAL: "kept",
    });
    expect(scrubbed).not.toHaveProperty("DSH_PHRONIA_CONTEXT_ID");
    expect(scrubbed).not.toHaveProperty("DSH_SHELL");
    expect(scrubbed).not.toHaveProperty("PHRONIA_CONTEXT_ID");
    expect(scrubbed).not.toHaveProperty("TRELLIS_CONTEXT_ID");
    expect(scrubbed).not.toHaveProperty("GITHUB_TOKEN");
    expect(scrubbed).not.toHaveProperty("AWS_SECRET_ACCESS_KEY");
    expect(scrubbed).not.toHaveProperty("SOME_API_KEY");
  });

  it("builds the versioned request shape", () => {
    const request = buildContextRequest({
      event: "session-start",
      projectRoot: root,
      sessionId: "s1",
      cwd: root,
      prompt: "do it",
      harnessVersion: "0.2.2",
      adapterId: "dsh@v2",
      step: 1,
      timeoutMs: 1000,
    });
    expect(request).toMatchObject({
      schemaVersion: 1,
      event: "session-start",
      platform: {
        id: "dsh",
        harnessVersion: "0.2.2",
        adapterId: "dsh@v2",
      },
      projectRoot: root,
      input: {
        session_id: "s1",
        cwd: root,
        prompt: "do it",
        native: { event: "session-start", step: 1 },
      },
      hints: {
        sessionId: "s1",
        cwd: root,
        prompt: "do it",
        allowSingleSessionFallback: false,
      },
    });
  });
});

describe("context bridge invocation", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-run-"));
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const baseOptions = () => ({
    event: "session-start" as const,
    projectRoot: root,
    sessionId: "s1",
    cwd: root,
    prompt: "do it",
    harnessVersion: "0.2.2",
    adapterId: "dsh@v2",
    step: 1,
    timeoutMs: 1000,
  });

  it("spawns the CLI with flags and streams the raw payload on stdin", async () => {
    let seen: ExecFileInvocation | null = null;
    const result = await runContextBridge(baseOptions(), {
      env: { PATH: "/bin" },
      execFile: (invocation) => {
        seen = invocation;
        return { stdout: success(), stderr: "" };
      },
    });
    expect(result.ok).toBe(true);
    expect(seen).not.toBeNull();
    const invocation = seen as unknown as ExecFileInvocation;
    expect(invocation.args).toEqual([
      "context",
      "--event",
      "session-start",
      "--platform",
      "dsh",
      "--adapter",
      "dsh@v2",
      "--project-root",
      root,
      "--input",
      "-",
      "--json",
    ]);
    expect(invocation.cwd).toBe(root);
    expect(invocation.env).toEqual({ PATH: "/bin" });
    expect(JSON.parse(invocation.input)).toMatchObject({
      session_id: "s1",
      cwd: root,
      prompt: "do it",
    });
  });

  it("returns a typed failure for invalid JSON", async () => {
    const result = await runContextBridge(baseOptions(), {
      execFile: () => ({ stdout: "not-json", stderr: "" }),
    });
    expect(result).toMatchObject({ ok: false, code: "invalid-json" });
  });

  it("rejects an unknown context schema", async () => {
    const result = await runContextBridge(baseOptions(), {
      execFile: () => ({
        stdout: JSON.stringify({ schemaVersion: 2, blocks: [] }),
        stderr: "",
      }),
    });
    expect(result).toMatchObject({ ok: false, code: "schema-mismatch" });
  });

  it("maps timeouts and missing binaries to distinct failures", async () => {
    const timeout = await runContextBridge(baseOptions(), {
      execFile: () => ({ stdout: "", stderr: "", error: "ETIMEDOUT" }),
    });
    expect(timeout).toMatchObject({ ok: false, code: "timeout" });

    const missing = await runContextBridge(baseOptions(), {
      execFile: () => ({
        stdout: "",
        stderr: "",
        error: "spawn phronia ENOENT",
      }),
    });
    expect(missing).toMatchObject({ ok: false, code: "cli-missing" });
  });
});
