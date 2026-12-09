import { describe, expect, it } from "vitest";
import {
  classifyZcodePluginSupport,
  classifyZcodeVersion,
  selectZcodePath,
  zcodePathLabel,
  zcodePluginGuidance,
} from "../../src/platform/zcode.js";

const handshake = {
  platform: "zcode",
  event: "session-start",
  adapterId: "zcode@v1",
  shimVersion: "0.6.17",
  observedPayloadKeys: ["session_id"],
  at: "2026-10-21T00:00:00Z",
};

describe("zcode build classification", () => {
  it("knows the disabled and restored generations", () => {
    expect(classifyZcodeVersion("3.7.9")).toBe("hooks-disabled");
    expect(classifyZcodeVersion("3.8.1")).toBe("hooks-restored");
    expect(classifyZcodeVersion("3.9.0")).toBe("unknown");
    expect(classifyZcodeVersion(null)).toBe("unknown");
  });
});

describe("zcode path selection", () => {
  it("falls back to prelude when hooks are disabled and no bridge exists", () => {
    const state = selectZcodePath({ version: "3.7.9" });
    expect(state.selected.kind).toBe("prelude");
    expect(state.reason).toBe("hooks-disabled-no-bridge");
  });

  it("uses the bridge when hooks are disabled but the bridge is installed", () => {
    const state = selectZcodePath({
      version: "3.7.9",
      bridgeInstalled: true,
      bridgePath: "~/.zcode/plugins/phronia-bridge.mjs",
    });
    expect(state.selected.kind).toBe("bridge");
    expect(zcodePathLabel(state.selected)).toContain("phronia-bridge");
  });

  it("assumes project hooks on a restored build", () => {
    const state = selectZcodePath({ version: "3.8.1" });
    expect(state.selected.kind).toBe("project-hooks");
    expect(state.trust).toBe("assumed");
  });

  it("confirms project hooks once a handshake exists", () => {
    const state = selectZcodePath({ version: "3.9.0", handshake });
    expect(state.selected.kind).toBe("project-hooks");
    expect(state.trust).toBe("confirmed");
    expect(state.reason).toBe("handshake observed");
  });

  it("prefers the project-local plugin when it is installed", () => {
    const state = selectZcodePath({
      version: "3.9.0",
      pluginInstalled: true,
      pluginDir: ".zcode/plugins/phronia",
    });
    expect(state.selected.kind).toBe("plugin");
    expect(state.trust).toBe("assumed");
    expect(zcodePathLabel(state.selected)).toContain(".zcode/plugins/phronia");
  });

  it("confirms the plugin path once a handshake exists", () => {
    const state = selectZcodePath({
      version: "3.9.0",
      handshake,
      pluginInstalled: true,
      pluginDir: ".zcode/plugins/phronia",
    });
    expect(state.selected.kind).toBe("plugin");
    expect(state.trust).toBe("confirmed");
    expect(state.reason).toBe("project plugin; handshake observed");
  });

  it("honors explicit pins above build evidence", () => {
    expect(
      selectZcodePath({ version: "3.8.1", pin: "prelude" }).selected.kind,
    ).toBe("prelude");
    expect(
      selectZcodePath({ version: "3.9.0", pin: "bridge" }).selected.kind,
    ).toBe("bridge");
    expect(
      selectZcodePath({ version: "3.7.9", pin: "project-hooks" }).selected.kind,
    ).toBe("project-hooks");
    expect(
      selectZcodePath({ version: "3.9.0", pin: "plugin" }).selected.kind,
    ).toBe("plugin");
  });
});

describe("zcode plugin support classification", () => {
  it("maps the project plugin generations", () => {
    expect(classifyZcodePluginSupport("3.16.3")).toBe("project-plugin-auto");
    expect(classifyZcodePluginSupport("3.17.0")).toBe("unknown");
    expect(classifyZcodePluginSupport("3.17.1")).toBe("project-plugin-dropped");
    expect(classifyZcodePluginSupport("3.17.2")).toBe("project-plugin-dropped");
    expect(classifyZcodePluginSupport("3.18.2")).toBe("project-plugin-dropped");
    expect(classifyZcodePluginSupport("3.19.0")).toBe(
      "project-plugin-trust-required",
    );
    expect(classifyZcodePluginSupport("4.2.0")).toBe(
      "project-plugin-trust-required",
    );
    expect(classifyZcodePluginSupport("4.2.0.11320")).toBe(
      "project-plugin-trust-required",
    );
    expect(classifyZcodePluginSupport(null)).toBe("unknown");
    expect(classifyZcodePluginSupport("garbage")).toBe("unknown");
  });
});

describe("zcode plugin path guidance", () => {
  it("uses the plugin automatically through 3.16.x", () => {
    const state = selectZcodePath({ version: "3.16.3", pluginInstalled: true });
    expect(state.selected.kind).toBe("plugin");
    expect(state.pluginSupport).toBe("project-plugin-auto");
    expect(state.pluginTrustRequired).toBe(false);
    expect(zcodePluginGuidance(state)).toEqual([]);
  });

  it("does not claim the plugin on a build that drops project dirs", () => {
    const state = selectZcodePath({ version: "3.18.2", pluginInstalled: true });
    expect(state.selected.kind).not.toBe("plugin");
    expect(state.pluginSupport).toBe("project-plugin-dropped");
    expect(state.reason).toContain("project plugin ignored");
    expect(zcodePluginGuidance(state)[0]).toContain(
      "ignores project plugins.dirs",
    );
  });

  it("marks a ZCode 4.x plugin as trust-required until a handshake arrives", () => {
    const pending = selectZcodePath({ version: "4.2.0", pluginInstalled: true });
    expect(pending.selected.kind).toBe("plugin");
    expect(pending.pluginTrustRequired).toBe(true);
    expect(zcodePluginGuidance(pending)[0]).toContain(
      "Workspace plugin trust required",
    );

    const confirmed = selectZcodePath({
      version: "4.2.0",
      pluginInstalled: true,
      handshake,
    });
    expect(confirmed.trust).toBe("confirmed");
    expect(confirmed.pluginTrustRequired).toBe(false);
    expect(zcodePluginGuidance(confirmed)).toEqual([]);
  });

  it("suggests the trust view when the build version is unknown", () => {
    const state = selectZcodePath({ version: null, pluginInstalled: true });
    expect(state.pluginSupport).toBe("unknown");
    expect(zcodePluginGuidance(state)[0]).toContain(
      "If the plugin is not active",
    );
    expect(zcodePluginGuidance({ ...state, trust: "confirmed" })).toEqual([]);
  });
});
