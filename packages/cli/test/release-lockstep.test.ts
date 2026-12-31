import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adaptersFor, satisfiesRange } from "@phronia/core";

const REPO_ROOT = path.resolve(
  fileURLToPath(new URL("../../..", import.meta.url)),
);

function readJson<T>(relative: string): T {
  return JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, relative), "utf8"),
  ) as T;
}

interface PackageManifest {
  name?: string;
  version?: string;
  engines?: Record<string, string>;
  files?: string[];
  dsh?: { manifestVersion?: number; bundle?: { patch?: string } };
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

describe("three-package release lockstep", () => {
  const core = readJson<PackageManifest>("packages/core/package.json");
  const cli = readJson<PackageManifest>("packages/cli/package.json");
  const dsh = readJson<PackageManifest>("packages/dsh-plugin/package.json");

  it("keeps core, cli, and dsh on the exact same version", () => {
    expect(core.version).toBeDefined();
    expect(cli.version).toBe(core.version);
    expect(dsh.version).toBe(core.version);
  });

  it("publishes the dsh plugin with its built entry and patch bundle", () => {
    expect(dsh.name).toBe("@phronia/dsh");
    expect(dsh.files).toEqual(expect.arrayContaining(["lib", "cordis.patch.yml"]));
    expect(dsh.dsh?.manifestVersion).toBe(1);
    expect(dsh.dsh?.bundle?.patch).toBe("cordis.patch.yml");
    // The plugin is a bridge, not a second host runtime: no runtime deps and
    // no installed @deepseek-ai peers.
    expect(dsh.dependencies ?? {}).toEqual({});
    expect(dsh.peerDependencies ?? {}).toEqual({});
  });

  it("matches engines.dsh to the union of the adapter shard ranges", () => {
    const engine = dsh.engines?.dsh;
    expect(engine).toBeDefined();
    const shards = adaptersFor("dsh");
    expect(shards.map((entry) => entry.id)).toEqual([
      "dsh@v1",
      "dsh@v2",
      "dsh@v3",
    ]);
    const ranges = shards.map((entry) => entry.harnessRange);
    for (const range of ranges) {
      expect(range, "each dsh shard declares a semver range").toBeTruthy();
    }

    // Union equality, not a string guess: for every representative version the
    // engine range accepts it exactly when at least one shard accepts it.
    const versions = [
      "0.0.9",
      "0.1.0-rc.6",
      "0.1.0",
      "0.1.9",
      "0.2.0-rc.1",
      "0.2.0-alpha.1",
      "0.2.0",
      "0.2.1-alpha.2",
      "0.2.2-rc.5",
      "0.2.9",
      "0.3.0",
      "0.3.0-rc.1",
      "0.3.9",
      "0.4.0-alpha.1",
      "0.4.0-rc.1",
      "0.4.0-rc.2",
      "0.4.0-rc.10",
      "0.4.0",
      "0.4.8",
      "0.5.0",
      "0.5.0-rc.1",
      "1.0.0",
    ];
    for (const version of versions) {
      const inEngine = satisfiesRange(version, engine ?? "");
      const inAnyShard = ranges.some((range) =>
        satisfiesRange(version, range ?? ""),
      );
      expect({ version, inEngine }).toEqual({ version, inEngine: inAnyShard });
    }
  });
});
