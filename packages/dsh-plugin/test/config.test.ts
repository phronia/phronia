import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_TIMEOUT_MS,
  resolveConfig,
} from "../src/config.js";

describe("dsh plugin config", () => {
  it("uses safe defaults", () => {
    expect(resolveConfig(undefined)).toEqual({
      enabled: true,
      cliPath: null,
      projectMarkers: [".phronia"],
      maxBytes: DEFAULT_MAX_BYTES,
      skipKeyword: null,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      subagentToolNames: ["subagent"],
      dispatchAdmission: "block",
      harnessVersion: null,
      dispatchProvider: "spawn",
    });
  });

  it("honors overrides", () => {
    expect(
      resolveConfig({
        enabled: false,
        cliPath: " /tmp/phronia ",
        projectMarkers: [".custom"],
        maxBytes: 1024,
        skipKeyword: " no-phronia ",
        timeoutMs: 2500,
        subagentToolNames: [" Task "],
        dispatchAdmission: "ask",
        harnessVersion: "0.2.2",
      }),
    ).toEqual({
      enabled: false,
      cliPath: "/tmp/phronia",
      projectMarkers: [".custom"],
      maxBytes: 1024,
      skipKeyword: "no-phronia",
      timeoutMs: 2500,
      subagentToolNames: ["task"],
      dispatchAdmission: "ask",
      harnessVersion: "0.2.2",
      dispatchProvider: "spawn",
    });
  });

  it("falls back for invalid numeric values", () => {
    const resolved = resolveConfig({ maxBytes: -1, timeoutMs: Number.NaN });
    expect(resolved.maxBytes).toBe(DEFAULT_MAX_BYTES);
    expect(resolved.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
  });
});
