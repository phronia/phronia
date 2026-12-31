import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  adapterIdForHarnessVersion,
  DSH_BACKGROUND_MATRIX,
  parseDshVersion,
  PLUGIN_API_VERSION,
  pluginVersion,
  subagentBackgroundForVersion,
  usesCommandResultEnvelope,
} from "../src/compat.js";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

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
    expect(adapterIdForHarnessVersion("0.4.0-rc.2")).toBe("dsh@v3");
    expect(adapterIdForHarnessVersion("0.4.0-rc.10")).toBe("dsh@v3");
    expect(adapterIdForHarnessVersion("0.4.0")).toBe("dsh@v3");
    expect(adapterIdForHarnessVersion("0.4.8")).toBe("dsh@v3");
  });

  it("fails closed for unknown and out-of-range versions", () => {
    expect(adapterIdForHarnessVersion(null)).toBeNull();
    expect(adapterIdForHarnessVersion("0.0.9")).toBeNull();
    expect(adapterIdForHarnessVersion("0.3.0")).toBeNull();
    expect(adapterIdForHarnessVersion("0.4.0-alpha.1")).toBeNull();
    expect(adapterIdForHarnessVersion("0.4.0-rc.1")).toBeNull();
    expect(adapterIdForHarnessVersion("0.5.0")).toBeNull();
    expect(adapterIdForHarnessVersion("1.0.0")).toBeNull();
  });

  it("reports the package version and API version", () => {
    expect(pluginVersion()).toBe(manifest.version);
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
    expect(subagentBackgroundForVersion("0.4.0-rc.2")).toBe("supported");
    expect(subagentBackgroundForVersion("0.4.8")).toBe("supported");
    expect(subagentBackgroundForVersion("0.4.0-rc.1")).toBe("unknown");
    expect(subagentBackgroundForVersion(null)).toBe("unknown");
    expect(subagentBackgroundForVersion("0.3.0")).toBe("unknown");
    expect(subagentBackgroundForVersion("1.0.0")).toBe("unknown");
    // A patch-level gap in the declared window is still unknown, not a guess.
    expect(subagentBackgroundForVersion("0.0.9")).toBe("unknown");
  });

  it("uses structured command results only for the verified 0.4 shard", () => {
    expect(usesCommandResultEnvelope("0.4.0-rc.2")).toBe(true);
    expect(usesCommandResultEnvelope("0.4.3")).toBe(true);
    expect(usesCommandResultEnvelope("0.4.0-alpha.1")).toBe(false);
    expect(usesCommandResultEnvelope("0.2.2")).toBe(false);
    expect(usesCommandResultEnvelope("0.3.0")).toBe(false);
    expect(usesCommandResultEnvelope("0.5.0")).toBe(false);
  });

  it("keeps the background matrix data-only and non-overlapping per version", () => {
    expect(DSH_BACKGROUND_MATRIX.length).toBeGreaterThan(0);
    // Every row is a bounded window; no row is an open-ended catch-all.
    for (const row of DSH_BACKGROUND_MATRIX) {
      expect(row.maxMinorExclusive).toBeGreaterThan(row.minMinor);
      expect(["supported", "foreground-only"]).toContain(row.background);
    }
    // Exactly one row wins for a representative version in every window.
    for (const version of ["0.1.0", "0.1.9", "0.2.0", "0.2.1", "0.2.9"]) {
      const parsed = parseDshVersion(version);
      const matches = DSH_BACKGROUND_MATRIX.filter((row) => {
        if (!parsed || parsed.minor < row.minMinor || parsed.minor >= row.maxMinorExclusive) {
          return false;
        }
        if (row.foregroundFromPatch === undefined) return true;
        return row.background === "supported"
          ? parsed.patch < row.foregroundFromPatch
          : parsed.patch >= row.foregroundFromPatch;
      });
      expect(matches, version).toHaveLength(1);
    }
  });
});
