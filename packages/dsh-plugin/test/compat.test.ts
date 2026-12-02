import { describe, expect, it } from "vitest";
import {
  adapterIdForHarnessVersion,
  detectHarnessVersion,
  parseDshVersion,
  PLUGIN_API_VERSION,
  pluginVersion,
  subagentBackgroundForVersion,
} from "../src/compat.js";

describe("dsh compatibility matrix", () => {
  it("parses prerelease harness versions", () => {
    expect(parseDshVersion("0.1.0-rc.6")).toEqual({
      major: 0,
      minor: 1,
      patch: 0,
      prerelease: "rc.6",
    });
    expect(parseDshVersion("v0.2.3-alpha.2")).toEqual({
      major: 0,
      minor: 2,
      patch: 3,
      prerelease: "alpha.2",
    });
    expect(parseDshVersion("nonsense")).toBeNull();
  });

  it("maps supported minor ranges to shards", () => {
    expect(adapterIdForHarnessVersion("0.1.0-rc.6")).toBe("dsh@v1");
    expect(adapterIdForHarnessVersion("0.1.9")).toBe("dsh@v1");
    expect(adapterIdForHarnessVersion("0.2.0-rc.1")).toBe("dsh@v2");
    expect(adapterIdForHarnessVersion("0.2.3-alpha.2")).toBe("dsh@v2");
  });

  it("fails closed for unknown and out-of-range versions", () => {
    expect(adapterIdForHarnessVersion(null)).toBeNull();
    expect(adapterIdForHarnessVersion("0.0.9")).toBeNull();
    expect(adapterIdForHarnessVersion("0.3.0")).toBeNull();
    expect(adapterIdForHarnessVersion("1.0.0")).toBeNull();
  });

  it("uses only the explicit config override for the harness version", () => {
    expect(detectHarnessVersion("0.2.2")).toBe("0.2.2");
    expect(detectHarnessVersion(" 0.1.0 ")).toBe("0.1.0");
    expect(detectHarnessVersion("")).toBeNull();
    expect(detectHarnessVersion(null)).toBeNull();
    expect(detectHarnessVersion(undefined)).toBeNull();
  });

  it("reports the package version and API version", () => {
    expect(pluginVersion()).toBe("2611.11.1");
    expect(PLUGIN_API_VERSION).toBe("1");
  });

  it("maps background support to the harness version", () => {
    expect(subagentBackgroundForVersion("0.1.0-rc.6")).toBe("supported");
    expect(subagentBackgroundForVersion("0.1.9")).toBe("supported");
    expect(subagentBackgroundForVersion("0.2.0-rc.1")).toBe("supported");
    expect(subagentBackgroundForVersion("0.2.0")).toBe("supported");
    expect(subagentBackgroundForVersion("0.2.1-alpha.2")).toBe(
      "foreground-only",
    );
    expect(subagentBackgroundForVersion("0.2.2")).toBe("foreground-only");
    expect(subagentBackgroundForVersion("0.2.3-alpha.2")).toBe(
      "foreground-only",
    );
    expect(subagentBackgroundForVersion(null)).toBe("unknown");
    expect(subagentBackgroundForVersion("0.3.0")).toBe("unknown");
    expect(subagentBackgroundForVersion("1.0.0")).toBe("unknown");
  });
});
