import fs, { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compareDrift,
  gitIgnoredPaths,
  loadBaseline,
  parseUpdateDryRun,
  runUpdateDryRun,
  structuralDrift,
  withoutGitIgnored,
} from "../src/idempotence.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const CLI_ENTRY = path.join(REPO_ROOT, "packages/cli/dist/index.js");
const BASELINE = path.join(REPO_ROOT, "packages/testing/baselines/dogfood-drift.json");

describe("idempotence report parsing", () => {
  it("classifies every dry-run section", () => {
    const report = parseUpdateDryRun(
      [
        "Scanning for changes...",
        "  New files (will add):",
        "    + .claude/agents/new.md",
        "  Template updated (will auto-update):",
        "    ↑ .phronia/scripts/task.py",
        "  Unchanged files (will skip):",
        "    ○ .phronia/scripts/__init__.py",
        "    ... and 239 more",
        "  Modified by you (need your decision):",
        "    ? .phronia/config.yaml",
        "  Deleted by you (preserved):",
        "    ✕ .opencode/package.json",
        "  User data (preserved):",
        "    ○ .phronia/spec/",
        "This will UPGRADE: 0.6.14 → 0.6.17",
      ].join("\n"),
    );

    expect(report.newFiles).toEqual([".claude/agents/new.md"]);
    expect(report.templateUpdated).toEqual([".phronia/scripts/task.py"]);
    expect(report.modified).toEqual([".phronia/config.yaml"]);
    expect(report.deleted).toEqual([".opencode/package.json"]);
    expect(report.userData).toEqual([".phronia/spec"]);
    expect(report.upgrade).toBe("0.6.14 → 0.6.17");
  });

  it("strips ANSI colour codes", () => {
    const report = parseUpdateDryRun(
      ["  Modified by you (need your decision):", "    \u001b[33m?\u001b[39m .phronia/workflow.md"].join(
        "\n",
      ),
    );
    expect(report.modified).toEqual([".phronia/workflow.md"]);
  });

  it("excludes gitignored generated files from every drift category", () => {
    const report = parseUpdateDryRun(
      [
        "  New files (will add):",
        "    + .zcode/hooks/new.py",
        "    + .claude/agents/new.md",
        "  Template updated (will auto-update):",
        "    ↑ .phronia/scripts/task.py",
        "  Modified by you (need your decision):",
        "    ? .zcode/plugins/phronia/.zcode-plugin/plugin.json",
        "    ? .phronia/config.yaml",
        "  Deleted by you (preserved):",
        "    ✕ .zcode/hooks/session-start.py",
      ].join("\n"),
    );
    const filtered = withoutGitIgnored(report, [
      ".zcode/hooks/new.py",
      ".zcode/plugins/phronia/.zcode-plugin/plugin.json",
      ".zcode/hooks/session-start.py",
    ]);
    expect(filtered.newFiles).toEqual([".claude/agents/new.md"]);
    expect(filtered.templateUpdated).toEqual([".phronia/scripts/task.py"]);
    expect(filtered.modified).toEqual([".phronia/config.yaml"]);
    expect(filtered.deleted).toEqual([]);
    expect(structuralDrift(filtered)).toEqual([
      ".claude/agents/new.md",
      ".phronia/scripts/task.py",
    ]);
  });

  it("identifies paths ignored by the repository git rules", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-ignore-probe-"));
    try {
      spawnSync("git", ["init", "-q"], { cwd: repo });
      fs.writeFileSync(path.join(repo, ".gitignore"), "generated/\n");
      expect(
        gitIgnoredPaths(repo, ["generated/plugin.json", "src/index.ts"]),
      ).toEqual(["generated/plugin.json"]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!existsSync(CLI_ENTRY))("dogfood idempotence", () => {
  it(
    "has no structural drift and no unexpected user drift",
    async () => {
      const report = runUpdateDryRun(REPO_ROOT);
      expect(report.exitCode, report.raw.slice(-2_000)).toBe(0);

      const ignoredPaths = gitIgnoredPaths(REPO_ROOT, [
        ...report.newFiles,
        ...report.templateUpdated,
        ...report.modified,
        ...report.deleted,
      ]);
      const committedReport = withoutGitIgnored(report, ignoredPaths);
      expect(structuralDrift(committedReport)).toEqual([]);

      const baseline = await loadBaseline(BASELINE);
      const comparison = compareDrift(committedReport, baseline);
      expect(
        comparison.newDrift,
        `New drift. Either fix the template/dogfood mismatch or record it intentionally:\n${comparison.newDrift.join("\n")}`,
      ).toEqual([]);
      expect(
        comparison.resolvedDrift,
        `Known drift disappeared. Update packages/testing/baselines/dogfood-drift.json:\n${comparison.resolvedDrift.join("\n")}`,
      ).toEqual([]);
    },
    120_000,
  );
});
