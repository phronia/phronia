import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildHandshake,
  hostEvidencePath,
  writePluginHandshake,
  type DshHandshakeCapabilities,
} from "../src/handshake.js";

const capabilities: DshHandshakeCapabilities = {
  sessionStart: true,
  workflowState: true,
  subagentContext: false,
  dispatchAdmission: "inject",
  shellIdentity: true,
  dispatch: false,
  wait: false,
  commands: false,
  subagentBackground: "unknown",
};

describe("plugin handshake", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-handshake-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("records identities, events, capabilities, and a timestamp", () => {
    const file = buildHandshake(
      {
        projectRoot: root,
        harnessVersion: "0.2.2",
        adapterId: "dsh@v2",
        events: ["shell/env", "agent/pre-step"],
        capabilities,
      },
      new Date("2026-12-02T00:00:00.000Z"),
    );
    expect(file).toMatchObject({
      schemaVersion: 1,
      platform: "dsh",
      adapterId: "dsh@v2",
      harnessVersion: "0.2.2",
      projectRoot: root,
      plugin: {
        id: "@phronia/dsh",
        apiVersion: "1",
        contextSchemaVersion: 1,
      },
      events: ["agent/pre-step", "shell/env"],
      at: "2026-12-02T00:00:00.000Z",
    });
    expect(JSON.stringify(file)).not.toContain("prompt");
    expect(JSON.stringify(file)).not.toContain("task");
  });

  it("only writes inside an existing .phronia root", () => {
    const result = writePluginHandshake({
      projectRoot: root,
      harnessVersion: null,
      adapterId: null,
      events: [],
      capabilities,
    });
    expect(result).toMatchObject({ written: false });
    expect(fs.existsSync(hostEvidencePath(root))).toBe(false);
  });

  it("writes atomically and skips identical content", () => {
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
    const input = {
      projectRoot: root,
      harnessVersion: "0.2.2",
      adapterId: "dsh@v2",
      events: ["agent/pre-step", "shell/env"],
      capabilities,
    };
    const first = writePluginHandshake(input);
    expect(first).toMatchObject({ written: true });
    const target = hostEvidencePath(root);
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readdirSync(path.dirname(target))).toEqual(["dsh.plugin.json"]);

    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as {
      adapterId: string;
    };
    expect(parsed.adapterId).toBe("dsh@v2");

    const second = writePluginHandshake(input);
    expect(second).toMatchObject({ written: false });
  });

  it("records an unknown adapter honestly", () => {
    fs.mkdirSync(path.join(root, ".phronia"), { recursive: true });
    writePluginHandshake({
      projectRoot: root,
      harnessVersion: null,
      adapterId: null,
      events: [],
      capabilities,
    });
    const parsed = JSON.parse(
      fs.readFileSync(hostEvidencePath(root), "utf8"),
    ) as { adapterId: string; harnessVersion: string | null };
    expect(parsed.adapterId).toBe("dsh@unknown");
    expect(parsed.harnessVersion).toBeNull();
  });
});
