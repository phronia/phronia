import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HOST_VERSION_PACKAGES,
  detectHarnessVersion,
} from "../src/host-version.js";

function writeManifest(filePath: string, name: string, version: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ name, version }));
}

describe("dsh harness-version probing", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-host-version-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("gives the explicit config override precedence over every probe", () => {
    const version = detectHarnessVersion({
      explicit: " 0.1.0 ",
      packageVersion: () => "0.2.3",
      packageRoot: root,
    });
    expect(version).toBe("0.1.0");
  });

  it("reads the host package lookup before touching the filesystem", () => {
    const asked: string[] = [];
    const version = detectHarnessVersion({
      explicit: null,
      packageVersion: (name) => {
        asked.push(name);
        return name === "@deepseek-ai/dsh-app-boot" ? "0.2.3-alpha.2" : null;
      },
      packageRoot: root,
    });
    expect(version).toBe("0.2.3-alpha.2");
    expect(asked).toEqual([HOST_VERSION_PACKAGES[0]]);
  });

  it("falls through to @deepseek-ai/dsh when app-boot is absent", () => {
    const version = detectHarnessVersion({
      packageVersion: (name) =>
        name === "@deepseek-ai/dsh" ? "0.2.2" : null,
      packageRoot: root,
    });
    expect(version).toBe("0.2.2");
  });

  it("resolves a package manifest when the host lookup misses", () => {
    const manifest = path.join(root, "resolved", "package.json");
    writeManifest(manifest, "@deepseek-ai/dsh-app-boot", "0.2.3-alpha.2");

    const version = detectHarnessVersion({
      resolvePackageJson: (name) =>
        name === "@deepseek-ai/dsh-app-boot" ? manifest : null,
      packageRoot: root,
    });
    expect(version).toBe("0.2.3-alpha.2");
  });

  it("walks ancestor node_modules from the plugin package root", () => {
    writeManifest(
      path.join(
        root,
        "node_modules",
        "@deepseek-ai",
        "dsh-app-boot",
        "package.json",
      ),
      "@deepseek-ai/dsh-app-boot",
      "0.2.3-alpha.2",
    );
    const packageRoot = path.join(root, "node_modules", "@phronia", "dsh");

    const version = detectHarnessVersion({
      packageRoot,
      resolvePackageJson: () => null,
    });
    expect(version).toBe("0.2.3-alpha.2");
  });

  it("ignores unparseable and mismatched manifests", () => {
    const badVersion = path.join(root, "bad-version", "package.json");
    writeManifest(badVersion, "@deepseek-ai/dsh-app-boot", "not-a-version");
    const wrongName = path.join(root, "wrong-name", "package.json");
    writeManifest(wrongName, "some-other-package", "0.2.3");

    const version = detectHarnessVersion({
      resolvePackageJson: (name) =>
        name === "@deepseek-ai/dsh-app-boot" ? badVersion : wrongName,
      packageRoot: path.join(root, "missing"),
    });
    expect(version).toBeNull();
  });

  it("returns null when every probe misses", () => {
    expect(
      detectHarnessVersion({
        packageRoot: path.join(root, "missing"),
        resolvePackageJson: () => null,
      }),
    ).toBeNull();
  });

  it("records a real but out-of-range version instead of discarding it", () => {
    const version = detectHarnessVersion({
      packageVersion: () => "0.3.0",
      packageRoot: root,
    });
    expect(version).toBe("0.3.0");
  });
});
