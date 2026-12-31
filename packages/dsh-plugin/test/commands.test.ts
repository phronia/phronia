import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMMAND_NAMES,
  createCommandDefinitions,
  registerCommands,
  type DshCommandDefinition,
  type CommandRunner,
} from "../src/commands.js";
import { resolveConfig } from "../src/config.js";

interface Call {
  file: string;
  args: string[];
  options: { cwd: string; input?: string };
}

function fakeRunner(overrides: { doctorOk?: boolean } = {}) {
  const calls: Call[] = [];
  const run: CommandRunner = async (file, args, options) => {
    calls.push({ file, args: [...args], options: { ...options } });
    if (args[0] === "context") {
      return {
        ok: true,
        stdout: JSON.stringify({
          schemaVersion: 1,
          blocks: [],
          session: {
            key: "dsh_abc",
            task: ".phronia/tasks/x",
            taskSource: "session:dsh_abc",
          },
        }),
        stderr: "",
      };
    }
    if (args[0] === "doctor") {
      return overrides.doctorOk === false
        ? { ok: false, stdout: "", stderr: "doctor failed" }
        : { ok: true, stdout: "adapter dsh@v2 ok", stderr: "" };
    }
    if (file === "git") {
      return { ok: true, stdout: " M a.ts\n", stderr: "" };
    }
    return { ok: true, stdout: "", stderr: "" };
  };
  return { run, calls };
}

describe("dsh commands", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-cmd-"));
    fs.mkdirSync(path.join(root, ".phronia", "tasks", "x"), { recursive: true });
    fs.mkdirSync(path.join(root, ".dsh"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".phronia", "tasks", "x", "task.json"),
      JSON.stringify({ id: "x", status: "in_progress" }),
    );
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function definitions(run: CommandRunner) {
    return createCommandDefinitions(resolveConfig(undefined), { run, env: {} });
  }

  it("registers all commands with recordInput false", () => {
    const { run } = fakeRunner();
    const defs = definitions(run);
    expect(defs.map((def) => def.name)).toEqual([
      COMMAND_NAMES.status,
      COMMAND_NAMES.finish,
      COMMAND_NAMES.doctor,
    ]);
    for (const def of defs) expect(def.recordInput).toBe(false);
  });

  it("registers only when the commands service is present", () => {
    const register = vi.fn(() => vi.fn());
    const dispose = registerCommands(
      { commands: { register }, logger: { warn: vi.fn() } },
      resolveConfig(undefined),
      { run: fakeRunner().run, env: {} },
    );
    expect(register).toHaveBeenCalledTimes(3);
    expect(dispose).toBeTypeOf("function");
    expect(registerCommands({ logger: { warn: vi.fn() } }, resolveConfig(undefined))).toBeNull();
  });

  it("reports the active task, task status, and git state read-only", async () => {
    const { run, calls } = fakeRunner();
    const status = definitions(run).find((def) => def.name === COMMAND_NAMES.status);
    const text = await status?.handler({ session_id: "abc", cwd: root });
    expect(text).toContain("Active task: .phronia/tasks/x");
    expect(text).toContain("Task status: in_progress");
    expect(text).toContain("Git:");
    expect(text).toContain("M a.ts");
    expect(calls.map((call) => call.args[0])).toEqual(["context", "status"]);
    expect(calls[1].file).toBe("git");
  });

  it("rejects unexpected arguments and attachments", async () => {
    const { run, calls } = fakeRunner();
    const status = definitions(run).find((def) => def.name === COMMAND_NAMES.status);
    expect(await status?.handler({ args: ["unexpected"], cwd: root })).toContain(
      "takes no arguments",
    );
    expect(
      await status?.handler({ attachments: [{}], cwd: root }),
    ).toContain("takes no arguments");
    expect(calls).toHaveLength(0);
  });

  it("finish is a read-only checklist and never clears state", async () => {
    const { run, calls } = fakeRunner();
    const finish = definitions(run).find((def) => def.name === COMMAND_NAMES.finish);
    const text = await finish?.handler({ session_id: "abc", cwd: root });
    expect(text).toContain("Phronia finish checklist (read-only)");
    expect(text).toContain("does not clear the active task");
    for (const call of calls) {
      if (call.file === "git") continue;
      expect(call.args[0]).not.toBe("update");
      expect(call.args[0]).not.toBe("task");
      expect(call.args[0]).not.toBe("integrate");
    }
  });

  it("doctor defaults to read-only and only fixes on --fix", async () => {
    const readOnly = fakeRunner();
    const doctor = definitions(readOnly.run).find(
      (def) => def.name === COMMAND_NAMES.doctor,
    );
    await doctor?.handler({ cwd: root });
    expect(readOnly.calls[0].args).toEqual([
      "doctor",
      "--platform",
      "dsh",
      "--no-fix",
    ]);

    const fix = fakeRunner();
    const doctorFix = definitions(fix.run).find(
      (def) => def.name === COMMAND_NAMES.doctor,
    );
    await doctorFix?.handler({ cwd: root, args: ["--fix"] });
    expect(fix.calls[0].args).toEqual(["doctor", "--platform", "dsh"]);

    const check = fakeRunner();
    const doctorCheck = definitions(check.run).find(
      (def) => def.name === COMMAND_NAMES.doctor,
    );
    await doctorCheck?.handler({ cwd: root, args: ["--check"] });
    expect(check.calls[0].args).toContain("--check");
    expect(check.calls[0].args).toContain("--no-fix");
  });

  it("rejects unknown doctor arguments without running anything", async () => {
    const { run, calls } = fakeRunner();
    const doctor = definitions(run).find((def) => def.name === COMMAND_NAMES.doctor);
    const text = await doctor?.handler({ cwd: root, args: ["--verbose"] });
    expect(text).toContain("unknown argument");
    expect(calls).toHaveLength(0);
  });

  it("returns a safe error when doctor fails", async () => {
    const { run } = fakeRunner({ doctorOk: false });
    const doctor = definitions(run).find((def) => def.name === COMMAND_NAMES.doctor);
    const text = await doctor?.handler({ cwd: root });
    expect(text).toContain("Phronia doctor failed");
    expect(text).toContain("doctor failed");
  });

  it("returns a safe message outside a Phronia project", async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-bare-"));
    try {
      const { run, calls } = fakeRunner();
      const status = definitions(run).find((def) => def.name === COMMAND_NAMES.status);
      const text = await status?.handler({ cwd: bare });
      expect(text).toContain("no .phronia project root");
      expect(calls).toHaveLength(0);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it("reads rawInput and returns a CommandResult envelope on 0.4", async () => {
    const { run, calls } = fakeRunner();
    const registered: DshCommandDefinition[] = [];
    const host = {
      commands: {
        register(definition: DshCommandDefinition) {
          registered.push(definition);
          return vi.fn();
        },
      },
      logger: { warn: vi.fn() },
    };
    registerCommands(host, resolveConfig(undefined), {
      run,
      env: {},
      commandResultEnvelope: true,
    });
    const status = registered.find((def) => def.name === COMMAND_NAMES.status);
    const result = await status?.handler({
      commandId: "cmd-1",
      rawInput: " unexpected",
      attachments: [],
      agent: { session: { header: { id: "abc", cwd: root } } },
    });
    expect(result).toMatchObject({ kind: "success" });
    expect(typeof result === "object" ? result.text : result).toContain(
      "takes no arguments",
    );
    expect(calls).toHaveLength(0);
  });

  it("uses the live working directory for command execution on 0.4", async () => {
    const { run, calls } = fakeRunner();
    const registered: DshCommandDefinition[] = [];
    const session = { header: { id: "abc", cwd: "/stale/header" } };
    const host = {
      commands: {
        register(definition: DshCommandDefinition) {
          registered.push(definition);
          return vi.fn();
        },
      },
      logger: { warn: vi.fn() },
      get: (name: string) =>
        name === "workingDirectory"
          ? { get: (candidate: unknown) => (candidate === session ? root : null) }
          : undefined,
    };
    registerCommands(host, resolveConfig(undefined), {
      run,
      env: {},
      commandResultEnvelope: true,
    });
    const status = registered.find((def) => def.name === COMMAND_NAMES.status);
    const result = await status?.handler({
      commandId: "cmd-2",
      rawInput: "",
      attachments: [],
      agent: { session },
    });
    expect(result).toMatchObject({ kind: "success" });
    expect(calls[0]?.options.cwd).toBe(root);
  });

  it("uses the invocation shape when the 0.4 version probe is unavailable", async () => {
    const { run, calls } = fakeRunner();
    const registered: DshCommandDefinition[] = [];
    const host = {
      commands: {
        register(definition: DshCommandDefinition) {
          registered.push(definition);
          return vi.fn();
        },
      },
      logger: { warn: vi.fn() },
    };
    registerCommands(host, resolveConfig(undefined), { run, env: {} });
    const status = registered.find((def) => def.name === COMMAND_NAMES.status);
    const structured = await status?.handler({
      commandId: "cmd-unknown",
      rawInput: " unexpected",
      attachments: [],
      agent: { session: { header: { id: "abc", cwd: root } } },
    });
    expect(structured).toMatchObject({ kind: "success" });
    expect(calls).toHaveLength(0);
    const legacy = await status?.handler({
      session_id: "abc",
      cwd: root,
      args: ["unexpected"],
    });
    expect(legacy).toContain("takes no arguments");
  });
});
