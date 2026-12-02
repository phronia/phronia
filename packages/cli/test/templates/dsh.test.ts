import { describe, expect, it } from "vitest";
import { collectDshTemplates } from "../../src/configurators/dsh.js";
import { collectPiTemplates } from "../../src/configurators/pi.js";

describe("dsh collectDshTemplates", () => {
  it("writes entry skills under .dsh/skills/ (dsh-native project root)", () => {
    const files = collectDshTemplates();

    // User-invocable entry points (no slash palette → delivered as skills)
    expect(files.has(".dsh/skills/phronia-start/SKILL.md")).toBe(true);
    expect(files.has(".dsh/skills/phronia-continue/SKILL.md")).toBe(true);
    expect(files.has(".dsh/skills/phronia-finish-work/SKILL.md")).toBe(true);

    // Platform-resolved placeholders: get_context.py calls carry --platform dsh
    const start = files.get(".dsh/skills/phronia-start/SKILL.md");
    expect(start).toContain("--platform dsh");
    expect(start).toContain("name: phronia-start");
  });

  it("renders CMD_REF as bare phronia-<name> skill references in entry skills", () => {
    const files = collectDshTemplates();
    const finish = files.get(".dsh/skills/phronia-finish-work/SKILL.md");
    // `{{CMD_REF:finish-work}}` → `` `phronia-finish-work` `` (dsh loads
    // skills by name through its skill-loader tool)
    expect(finish).toContain("`phronia-finish-work`");
  });

  it("writes child-only role skills under .dsh/skills/phronia-agent-*", () => {
    const files = collectDshTemplates();

    for (const role of ["implement", "check", "research"]) {
      const key = `.dsh/skills/phronia-agent-${role}/SKILL.md`;
      const content = files.get(key);
      expect(content, `missing ${key}`).toBeDefined();
      expect(content).toContain(`name: phronia-agent-${role}`);
      expect(content).toContain("user-invocable: false");
      expect(content).toContain("child-agent-only");
      expect(content).toContain("## Recursion Guard");
    }
  });

  it("applies the pull-based prelude to implement/check but not research", () => {
    const files = collectDshTemplates();

    for (const role of ["implement", "check"]) {
      const content = files.get(`.dsh/skills/phronia-agent-${role}/SKILL.md`);
      expect(content).toContain("## Required: Load Phronia Context First");
      expect(content).toContain(`${role}.jsonl`);
      expect(content).toContain("Active task:");
    }

    const research = files.get(".dsh/skills/phronia-agent-research/SKILL.md");
    expect(research).not.toContain("## Required: Load Phronia Context First");
    expect(research).toContain("Persist");
    expect(research).toContain("task.py current --source");
  });

  it("writes role skills only under .dsh (never a shared or agents path)", () => {
    const files = collectDshTemplates();
    for (const key of files.keys()) {
      if (key.includes("phronia-agent-")) {
        expect(key.startsWith(".dsh/skills/phronia-agent-")).toBe(true);
        expect(key.startsWith(".agents/skills/")).toBe(false);
        expect(key.startsWith(".dsh/agents/")).toBe(false);
      }
    }
  });

  it("writes workflow + bundled skills to the shared .agents/skills/ root only", () => {
    const files = collectDshTemplates();
    expect(files.has(".agents/skills/phronia-check/SKILL.md")).toBe(true);
    expect(files.has(".agents/skills/phronia-before-dev/SKILL.md")).toBe(true);
    expect(files.has(".agents/skills/phronia-meta/SKILL.md")).toBe(true);
    // Command-as-skill files stay dsh-private (Codex owns the shared
    // phronia-start/continue/finish-work fallback copies).
    expect(files.has(".agents/skills/phronia-start/SKILL.md")).toBe(false);
    expect(files.has(".agents/skills/phronia-finish-work/SKILL.md")).toBe(
      false,
    );
  });

  it("renders .agents/skills/ files byte-identically to Pi's shared writes", () => {
    const dshFiles = collectDshTemplates();
    const piFiles = collectPiTemplates();
    for (const [key, content] of dshFiles) {
      if (!key.startsWith(".agents/skills/")) continue;
      expect(
        piFiles.get(key),
        `${key} must be byte-identical to Pi's shared-skill write`,
      ).toBe(content);
    }
  });

  it("ships an operator guide and no hooks/settings files", () => {
    const files = collectDshTemplates();
    expect(files.get(".dsh/DSH.md")).toBeDefined();
    for (const key of files.keys()) {
      expect(key.startsWith(".dsh/hooks")).toBe(false);
      expect(key).not.toBe(".dsh/settings.json");
      expect(key).not.toBe(".dsh/config.toml");
    }
  });
});
