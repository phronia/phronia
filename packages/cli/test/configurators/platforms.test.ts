import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  getConfiguredPlatforms,
  configurePlatform,
  collectPlatformTemplates,
  PLATFORM_IDS,
} from "../../src/configurators/index.js";
import { AI_TOOLS, getManagedPaths } from "../../src/types/ai-tools.js";
import {
  setWriteMode,
  startRecordingWrites,
  stopRecordingWrites,
} from "../../src/utils/file-writer.js";
import { initializeHashes } from "../../src/utils/template-hash.js";
import {
  getAllAgents as getAllCodexAgents,
  getConfigTemplate as getCodexConfigTemplate,
  getHooksConfig as getCodexHooksConfig,
} from "../../src/templates/codex/index.js";
import {
  getAllHooks as getAllCopilotHooks,
  getHooksConfig as getCopilotHooksConfig,
} from "../../src/templates/copilot/index.js";
import { getHooksConfig as getCursorHooksConfig } from "../../src/templates/cursor/index.js";
import {
  getAllAgents as getPiAgents,
  getExtensionTemplate as getPiExtensionTemplate,
  getSettingsTemplate as getPiSettings,
} from "../../src/templates/pi/index.js";
import {
  settingsTemplate as claudeSettingsTemplate,
  getStatuslineHook,
} from "../../src/templates/claude/index.js";
import {
  resolvePlaceholders,
  resolveAllAsSkills,
  resolveAllAsSkillsNeutral,
  resolveBundledSkills,
  resolveCommands,
  resolveSkills,
  wrapWithCommandFrontmatter,
  replacePythonCommandLiterals,
  setResolvedPythonCommand,
  resetResolvedPythonCommand,
} from "../../src/configurators/shared.js";

const BUNDLED_SKILL_NAMES = [
  "phronia-channel",
  "phronia-meta",
  "phronia-session-insight",
  "phronia-spec-bootstrap",
];
const BUNDLED_SKILL_NAME = "phronia-meta";
const BUNDLED_REFERENCE = path.join(
  BUNDLED_SKILL_NAME,
  "references",
  "local-architecture",
  "overview.md",
);
const SPEC_BOOTSTRAP_REFERENCE = path.join(
  "phronia-spec-bootstrap",
  "references",
  "spec-writing.md",
);

function readConfiguredFile(root: string, relativePath: string): string {
  return fs.readFileSync(path.join(root, ...relativePath.split("/")), "utf-8");
}

// =============================================================================
// configure ⟷ collectTemplates parity oracle
//
// `collectTemplates` is the single description of a platform's file set;
// `configure` writes it. Both directions must hold, and only the forward one
// ("every collected file is on disk") used to be asserted — which is how
// 0.5.5 shipped `.agents/skills/phronia-start/SKILL.md` from `configureCodex`
// with no matching `collectTemplates` entry, leaving upgraders without the
// file after `trellis update` (see manifests/0.5.7.json).
// =============================================================================

/**
 * Paths `configure` writes on purpose that `collectTemplates` does not
 * describe. Exactly one, and it is deliberate.
 *
 * `.claude/hooks/statusline.py` is written only by
 * `trellis init --with-statusline`. Keeping it out of `collectTemplates` is
 * intentional and separately locked by regression.test.ts
 * "[statusline-opt-in] statusline.py is not in claude's collected templates":
 * `analyzeChanges()` classifies a collected-but-absent file as a new file and
 * would force-install the statusline onto projects that opted out.
 *
 * Known consequence, documented but deliberately NOT fixed here (see
 * `.phronia/tasks/08-06-converge-platform-templates/research/configure-vs-collect-inventory.md`):
 * init records the file in `.template-hashes.json`, then
 * `pruneOrphanManifestKeys` drops it as an orphan because it is in neither
 * `collectTemplates` nor a migration — so an opted-in user's `statusline.py`
 * is frozen after their first `trellis update` and is left behind by
 * `trellis uninstall`.
 */
const CONFIGURE_ONLY_PATHS = new Set([
  ".claude/hooks/statusline.py",
  // ZCode merges this file instead of writing a fixed template: it carries the
  // user's existing plugins/hooks and only adds the Phronia plugin entry.
  ".zcode/config.json",
]);

/**
 * Directories `configure` creates with no file underneath. A
 * `Map<path, content>` cannot express an empty directory, so each one is
 * named here against the platform that needs it.
 */
const CONFIGURE_ONLY_EMPTY_DIRS: Partial<Record<(typeof PLATFORM_IDS)[number], string[]>> =
  {
    // Phronia ships no Codex-specific skills (they all land in
    // `.agents/skills/`, which Codex reads too). The directory is still
    // created so users have the conventional place for their own.
    codex: [".codex/skills"],
  };

/** Every file under `root`, as POSIX paths relative to `root`. */
function walkFiles(root: string, rel = ""): string[] {
  const found: string[] = [];
  const absDir = rel ? path.join(root, ...rel.split("/")) : root;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relEntry = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...walkFiles(root, relEntry));
    } else {
      found.push(relEntry);
    }
  }
  return found;
}

/** Directories under `root` with no file anywhere beneath them. */
function walkEmptyDirs(root: string, rel = ""): string[] {
  const found: string[] = [];
  const absDir = rel ? path.join(root, ...rel.split("/")) : root;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const relEntry = rel ? `${rel}/${entry.name}` : entry.name;
    if (walkFiles(root, relEntry).length === 0) {
      found.push(relEntry);
    } else {
      found.push(...walkEmptyDirs(root, relEntry));
    }
  }
  return found;
}

/** Snapshot every file under `root` as path → content. */
function snapshotDir(root: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  for (const relPath of walkFiles(root)) {
    snapshot.set(relPath, readConfiguredFile(root, relPath));
  }
  return snapshot;
}

// =============================================================================
// getConfiguredPlatforms — detects Phronia-owned platform files
// =============================================================================

describe("getConfiguredPlatforms", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-platforms-"));
    setWriteMode("force");
  });

  afterEach(() => {
    stopRecordingWrites();
    setWriteMode("ask");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty set when no platform dirs exist", () => {
    const result = getConfiguredPlatforms(tmpDir);
    expect(result.size).toBe(0);
  });

  it("does not treat native platform directories as Phronia installations", () => {
    for (const id of PLATFORM_IDS) {
      fs.mkdirSync(path.join(tmpDir, AI_TOOLS[id].configDir), {
        recursive: true,
      });
    }

    expect([...getConfiguredPlatforms(tmpDir)]).toEqual([]);
  });

  it("detects Phronia-namespaced legacy Windsurf workflows as devin", () => {
    const workflowsDir = path.join(tmpDir, ".windsurf", "workflows");
    fs.mkdirSync(workflowsDir, {
      recursive: true,
    });
    expect(getConfiguredPlatforms(tmpDir).has("devin")).toBe(false);

    fs.writeFileSync(path.join(workflowsDir, "phronia-continue.md"), "# Phronia");
    const result = getConfiguredPlatforms(tmpDir);
    expect(result.has("devin")).toBe(true);
  });

  it("detects every platform from the files Phronia tracked for it", async () => {
    for (const id of PLATFORM_IDS) {
      const platformRoot = path.join(tmpDir, id);
      fs.mkdirSync(platformRoot, { recursive: true });
      const written = startRecordingWrites(platformRoot);
      try {
        await configurePlatform(id, platformRoot);
      } finally {
        stopRecordingWrites();
      }
      fs.mkdirSync(path.join(platformRoot, ".phronia"), { recursive: true });
      initializeHashes(platformRoot, { trackedPaths: written });

      expect([...getConfiguredPlatforms(platformRoot)]).toEqual([id]);
    }
  });

  it("ignores unrelated directories", () => {
    fs.mkdirSync(path.join(tmpDir, ".vscode"));
    fs.mkdirSync(path.join(tmpDir, ".git"));
    const result = getConfiguredPlatforms(tmpDir);
    expect(result.size).toBe(0);
  });
});

// =============================================================================
// configurePlatform — copies templates to target directory
// =============================================================================

describe("configurePlatform", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-configure-"));
    // Use force mode to avoid interactive prompts
    setWriteMode("force");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    setWriteMode("ask");
  });

  it("configurePlatform('claude-code') creates .claude directory", async () => {
    await configurePlatform("claude-code", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".claude"))).toBe(true);
  });

  it("configurePlatform('cursor') creates .cursor directory", async () => {
    await configurePlatform("cursor", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".cursor"))).toBe(true);
  });

  it("configurePlatform('opencode') creates .opencode directory", async () => {
    await configurePlatform("opencode", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".opencode"))).toBe(true);
  });

  it("configurePlatform('codex') creates .agents/skills directory", async () => {
    await configurePlatform("codex", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".agents", "skills"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".codex"))).toBe(true);
  });

  it("configurePlatform writes collected templates byte-for-byte for every platform", async () => {
    for (const id of PLATFORM_IDS) {
      const platformDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `phronia-parity-${id}-`),
      );
      try {
        await configurePlatform(id, platformDir);
        const templates = collectPlatformTemplates(id);
        expect(
          templates,
          `${id} should expose template tracking`,
        ).toBeInstanceOf(Map);
        if (!templates) {
          throw new Error(`${id} did not expose template tracking`);
        }

        for (const [relativePath, expectedContent] of templates) {
          const targetPath = path.join(platformDir, ...relativePath.split("/"));
          expect(
            fs.existsSync(targetPath),
            `${id} should write ${relativePath}`,
          ).toBe(true);
          expect(readConfiguredFile(platformDir, relativePath)).toBe(
            expectedContent,
          );
        }
      } finally {
        fs.rmSync(platformDir, { recursive: true, force: true });
      }
    }
  });

  it("configurePlatform writes no file collectTemplates does not describe, for every platform", async () => {
    // The reverse of the assertion above. Without it, "configure writes a file
    // collectTemplates forgot" passes the suite silently — the exact failure
    // mode that shipped in 0.5.5 (codex phronia-start).
    for (const id of PLATFORM_IDS) {
      const platformDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `phronia-reverse-${id}-`),
      );
      try {
        await configurePlatform(id, platformDir);
        const templates = collectPlatformTemplates(id);
        if (!templates) {
          throw new Error(`${id} did not expose template tracking`);
        }

        const undescribed = walkFiles(platformDir).filter(
          (relPath) =>
            !templates.has(relPath) && !CONFIGURE_ONLY_PATHS.has(relPath),
        );
        expect(
          undescribed,
          `${id} wrote files that collectTemplates does not describe`,
        ).toEqual([]);

        expect(
          walkEmptyDirs(platformDir),
          `${id} created empty directories not named in CONFIGURE_ONLY_EMPTY_DIRS`,
        ).toEqual(CONFIGURE_ONLY_EMPTY_DIRS[id] ?? []);

        // Idempotency: init runs configure, update runs collectTemplates, and
        // re-running init must not accumulate or rewrite anything.
        const first = snapshotDir(platformDir);
        await configurePlatform(id, platformDir);
        expect(snapshotDir(platformDir), `${id} is not idempotent`).toEqual(
          first,
        );
      } finally {
        fs.rmSync(platformDir, { recursive: true, force: true });
      }
    }
  });

  it("configurePlatform and collectTemplates agree under Windows python rendering", async () => {
    // `collectPlatformTemplates` rewrites python3 → python for the whole map in
    // one place; `configure` has to reach the same bytes. A site that writes
    // raw content is invisible on macOS/Linux, where the rewrite is a no-op.
    setResolvedPythonCommand("python");
    try {
      for (const id of PLATFORM_IDS) {
        const platformDir = fs.mkdtempSync(
          path.join(os.tmpdir(), `phronia-win-${id}-`),
        );
        try {
          await configurePlatform(id, platformDir);
          const templates = collectPlatformTemplates(id);
          if (!templates) {
            throw new Error(`${id} did not expose template tracking`);
          }

          const onDisk = walkFiles(platformDir);
          expect(
            onDisk.filter(
              (relPath) =>
                !templates.has(relPath) && !CONFIGURE_ONLY_PATHS.has(relPath),
            ),
            `${id} wrote undescribed files under Windows rendering`,
          ).toEqual([]);

          for (const [relativePath, expectedContent] of templates) {
            expect(
              onDisk.includes(relativePath),
              `${id} should write ${relativePath}`,
            ).toBe(true);
            expect(
              readConfiguredFile(platformDir, relativePath),
              `${id}: ${relativePath} differs under Windows rendering`,
            ).toBe(expectedContent);
          }
        } finally {
          fs.rmSync(platformDir, { recursive: true, force: true });
        }
      }
    } finally {
      resetResolvedPythonCommand();
    }
  });

  it("configurePlatform('claude-code', --with-statusline) writes exactly one undescribed file", async () => {
    // The one named exemption, exercised. `--with-statusline` is the only opt-in
    // that adds a file `collectTemplates` does not describe; if it ever adds a
    // second, CONFIGURE_ONLY_PATHS has to grow and say why.
    await configurePlatform("claude-code", tmpDir, { withStatusline: true });
    const templates = collectPlatformTemplates("claude-code");
    if (!templates) {
      throw new Error("claude-code did not expose template tracking");
    }

    const undescribed = walkFiles(tmpDir).filter(
      (relPath) => !templates.has(relPath),
    );
    expect(undescribed).toEqual([".claude/hooks/statusline.py"]);
    expect(readConfiguredFile(tmpDir, ".claude/hooks/statusline.py")).toBe(
      replacePythonCommandLiterals(getStatuslineHook()),
    );
  });

  it("configurePlatform('codex') writes shared skill templates from common source", async () => {
    await configurePlatform("codex", tmpDir);

    // Codex writes shared skills under `.agents/skills/` using the neutral
    // placeholder resolver so the rendered files are byte-identical to
    // Gemini's writes for the same skill names — see issue #224 fix.
    // `phronia-start` is included via `resolveAllAsSkillsNeutral` directly —
    // it's the user-invocable fallback referenced by the <phronia-bootstrap>
    // notice in inject-workflow-state.py (the SessionStart hook was removed
    // for de-recursion).
    const expected = resolveAllAsSkillsNeutral(AI_TOOLS.codex.templateContext);
    const skillsRoot = path.join(tmpDir, ".agents", "skills");
    const actualNames = fs
      .readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(actualNames).toEqual(
      [...expected.map((s) => s.name), ...BUNDLED_SKILL_NAMES].sort(),
    );

    for (const skill of expected) {
      const skillPath = path.join(skillsRoot, skill.name, "SKILL.md");
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf-8")).toBe(skill.content);
    }
    expect(fs.existsSync(path.join(skillsRoot, BUNDLED_REFERENCE))).toBe(true);
    expect(
      fs.existsSync(path.join(skillsRoot, "phronia-start", "SKILL.md")),
    ).toBe(true);
  });

  it("configurePlatform('codex') writes custom agents and config", async () => {
    await configurePlatform("codex", tmpDir);

    const expectedAgents = getAllCodexAgents();
    const codexAgentsRoot = path.join(tmpDir, ".codex", "agents");
    const actualAgentNames = fs
      .readdirSync(codexAgentsRoot)
      .map((file) => file.replace(".toml", ""))
      .sort();

    expect(actualAgentNames).toEqual(
      expectedAgents.map((agent) => agent.name).sort(),
    );

    for (const agent of expectedAgents) {
      const agentPath = path.join(codexAgentsRoot, `${agent.name}.toml`);
      expect(fs.existsSync(agentPath)).toBe(true);
      const written = fs.readFileSync(agentPath, "utf-8");
      // Native SubagentStart injects context, while every profile retains a
      // marker-gated active-task pull fallback when the hook is unavailable.
      expect(written).toBe(replacePythonCommandLiterals(agent.content));
      expect(written).toContain("<!-- phronia-hook-injected -->");
      expect(written).toContain("Active task: <path>");
      expect(written).not.toContain("Required: Load Phronia Context First");
    }

    const config = getCodexConfigTemplate();
    const configPath = path.join(tmpDir, ".codex", config.targetPath);
    expect(fs.existsSync(configPath)).toBe(true);
    expect(fs.readFileSync(configPath, "utf-8")).toBe(
      replacePythonCommandLiterals(config.content),
    );
  });

  it("configurePlatform('codex') resolves PYTHON_CMD in hooks.json", async () => {
    await configurePlatform("codex", tmpDir);

    const hooksPath = path.join(tmpDir, ".codex", "hooks.json");
    expect(fs.existsSync(hooksPath)).toBe(true);
    const content = fs.readFileSync(hooksPath, "utf-8");
    const expectedPythonCmd =
      process.platform === "win32" ? "python" : "python3";
    expect(content).toContain(
      `"command": "${expectedPythonCmd} -X utf8 .codex/hooks/phronia-hook.py --event user-prompt --platform codex"`,
    );
    expect(content).not.toContain("{{PYTHON_CMD}}");
  });

  it("configurePlatform('kiro') creates .kiro/skills directory", async () => {
    await configurePlatform("kiro", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".kiro", "skills"))).toBe(true);
  });

  it("configurePlatform('kiro') writes all skill templates from common source", async () => {
    await configurePlatform("kiro", tmpDir);

    const expected = resolveAllAsSkills(AI_TOOLS.kiro.templateContext);
    const skillsRoot = path.join(tmpDir, ".kiro", "skills");
    const actualNames = fs
      .readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(actualNames).toEqual(
      [...expected.map((s) => s.name), ...BUNDLED_SKILL_NAMES].sort(),
    );

    for (const skill of expected) {
      const skillPath = path.join(skillsRoot, skill.name, "SKILL.md");
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf-8")).toBe(skill.content);
    }
    expect(fs.existsSync(path.join(skillsRoot, BUNDLED_REFERENCE))).toBe(true);
  });

  it("configurePlatform('kiro') writes main agent, IDE hook, and shared hooks", async () => {
    await configurePlatform("kiro", tmpDir);

    const expectedPythonCmd =
      process.platform === "win32" ? "python" : "python3";

    // Shared hooks now include per-turn + session-start, not just subagent.
    const hooksDir = path.join(tmpDir, ".kiro", "hooks");
    for (const script of [
      "inject-workflow-state.py",
      "session-start.py",
      "inject-subagent-context.py",
    ]) {
      expect(fs.existsSync(path.join(hooksDir, script))).toBe(true);
    }

    // Main `trellis` agent wires per-turn + session-start hooks; PYTHON_CMD
    // resolved.
    const trellisPath = path.join(tmpDir, ".kiro", "agents", "phronia.json");
    expect(fs.existsSync(trellisPath)).toBe(true);
    const trellisRaw = fs.readFileSync(trellisPath, "utf-8");
    expect(trellisRaw).not.toContain("{{PYTHON_CMD}}");
    const trellis = JSON.parse(trellisRaw) as {
      resources?: string[];
      hooks?: Record<string, { command: string }[]>;
    };
    expect(trellis.hooks?.userPromptSubmit?.[0].command).toBe(
      `${expectedPythonCmd} .kiro/hooks/phronia-hook.py --event user-prompt --platform kiro`,
    );
    expect(trellis.hooks?.agentSpawn?.[0].command).toBe(
      `${expectedPythonCmd} .kiro/hooks/phronia-hook.py --event session-start --platform kiro`,
    );
    expect(trellis.resources).toContain("file://.phronia/workflow.md");

    // 3 sub-agents keep their inject-subagent-context.py spawn hook.
    for (const name of [
      "phronia-implement",
      "phronia-check",
      "phronia-research",
    ]) {
      const sub = JSON.parse(
        fs.readFileSync(
          path.join(tmpDir, ".kiro", "agents", `${name}.json`),
          "utf-8",
        ),
      ) as { hooks?: Record<string, { command: string }[]> };
      expect(sub.hooks?.agentSpawn?.[0].command).toBe(
        `${expectedPythonCmd} .kiro/hooks/phronia-hook.py --event subagent-spawn --platform kiro`,
      );
    }

    // IDE `.kiro.hook` written with PYTHON_CMD resolved and valid schema.
    const ideHookPath = path.join(hooksDir, "phronia-workflow-state.kiro.hook");
    expect(fs.existsSync(ideHookPath)).toBe(true);
    const ideRaw = fs.readFileSync(ideHookPath, "utf-8");
    expect(ideRaw).not.toContain("{{PYTHON_CMD}}");
    const ideHook = JSON.parse(ideRaw) as {
      when: { type: string };
      then: { type: string; command: string };
    };
    expect(ideHook.when.type).toBe("promptSubmit");
    expect(ideHook.then.type).toBe("runCommand");
    expect(ideHook.then.command).toBe(
      `${expectedPythonCmd} .kiro/hooks/phronia-hook.py --event user-prompt --platform kiro`,
    );
  });

  it("configurePlatform('gemini') creates .gemini directory", async () => {
    await configurePlatform("gemini", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".gemini"))).toBe(true);
  });

  it("configurePlatform('gemini') writes TOML commands + SKILL.md skills", async () => {
    await configurePlatform("gemini", tmpDir);

    // Commands as TOML
    const commandsDir = path.join(tmpDir, ".gemini", "commands", "phronia");
    expect(fs.existsSync(commandsDir)).toBe(true);
    const tomlFiles = fs
      .readdirSync(commandsDir)
      .filter((f) => f.endsWith(".toml"));
    expect(tomlFiles.length).toBe(
      resolveCommands(AI_TOOLS.gemini.templateContext).length,
    );

    // Skills as SKILL.md under the shared `.agents/skills/` root (Gemini CLI
    // 0.40+ reads this directory as a workspace alias). The platform-private
    // `.gemini/skills/` directory must NOT exist — writing there causes the
    // duplicate-skill warnings reported in issue #224.
    expect(fs.existsSync(path.join(tmpDir, ".gemini", "skills"))).toBe(false);
    const skillsDir = path.join(tmpDir, ".agents", "skills");
    expect(fs.existsSync(skillsDir)).toBe(true);
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    expect(skillDirs.length).toBe(
      resolveSkills(AI_TOOLS.gemini.templateContext).length +
        resolveBundledSkills(AI_TOOLS.gemini.templateContext).filter((file) =>
          file.relativePath.endsWith("/SKILL.md"),
        ).length,
    );
    for (const dir of skillDirs) {
      expect(dir.name.startsWith("phronia-")).toBe(true);
      expect(fs.existsSync(path.join(skillsDir, dir.name, "SKILL.md"))).toBe(
        true,
      );
    }
  });

  it("configurePlatform('gemini') does not include compiled artifacts", async () => {
    await configurePlatform("gemini", tmpDir);

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else files.push(entry.name);
      }
      return files;
    };

    const allFiles = walk(path.join(tmpDir, ".gemini"));
    for (const file of allFiles) {
      expect(file).not.toMatch(/\.js$/);
      expect(file).not.toMatch(/\.d\.ts$/);
      expect(file).not.toMatch(/\.js\.map$/);
      expect(file).not.toMatch(/\.d\.ts\.map$/);
    }
  });

  it("configurePlatform('antigravity') creates .agent/workflows directory", async () => {
    await configurePlatform("antigravity", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".agent", "workflows"))).toBe(true);
  });

  it("configurePlatform('antigravity') writes all workflow templates from common source", async () => {
    await configurePlatform("antigravity", tmpDir);

    const expected = resolveCommands(AI_TOOLS.antigravity.templateContext);
    const workflowsRoot = path.join(tmpDir, ".agent", "workflows");
    const actualNames = fs
      .readdirSync(workflowsRoot, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name.replace(/\.md$/, ""))
      .sort();

    expect(actualNames).toEqual(expected.map((c) => c.name).sort());

    for (const cmd of expected) {
      const workflowPath = path.join(workflowsRoot, `${cmd.name}.md`);
      expect(fs.existsSync(workflowPath)).toBe(true);
      expect(fs.readFileSync(workflowPath, "utf-8")).toBe(cmd.content);
    }
  });

  it("configurePlatform('devin') creates .devin/workflows directory", async () => {
    await configurePlatform("devin", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".devin", "workflows"))).toBe(true);
  });

  it("configurePlatform('devin') writes workflows + skills", async () => {
    await configurePlatform("devin", tmpDir);

    // Commands as workflows
    const workflowsRoot = path.join(tmpDir, ".devin", "workflows");
    expect(fs.existsSync(workflowsRoot)).toBe(true);
    const wfFiles = fs
      .readdirSync(workflowsRoot)
      .filter((f) => f.endsWith(".md"));
    expect(wfFiles.length).toBe(
      resolveCommands(AI_TOOLS.devin.templateContext).length,
    );

    // Skills
    const skillsDir = path.join(tmpDir, ".devin", "skills");
    expect(fs.existsSync(skillsDir)).toBe(true);
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    expect(skillDirs.length).toBe(
      resolveSkills(AI_TOOLS.devin.templateContext).length +
        resolveBundledSkills(AI_TOOLS.devin.templateContext).filter((file) =>
          file.relativePath.endsWith("/SKILL.md"),
        ).length,
    );
  });

  it("configurePlatform('qoder') creates .qoder directory", async () => {
    await configurePlatform("qoder", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".qoder"))).toBe(true);
  });

  it("configurePlatform('qoder') writes commands + skills with the correct split", async () => {
    await configurePlatform("qoder", tmpDir);

    const ctx = AI_TOOLS.qoder.templateContext;
    const expectedCommands = resolveCommands(ctx);
    const expectedSkills = resolveSkills(ctx);

    const commandsDir = path.join(tmpDir, ".qoder", "commands");
    const actualCommandFiles = fs
      .readdirSync(commandsDir)
      .filter((f) => f.endsWith(".md"))
      .sort();
    expect(actualCommandFiles).toEqual(
      expectedCommands.map((c) => `phronia-${c.name}.md`).sort(),
    );
    for (const cmd of expectedCommands) {
      const name = `phronia-${cmd.name}`;
      const filePath = path.join(commandsDir, `${name}.md`);
      const actual = fs.readFileSync(filePath, "utf-8");
      expect(actual).toBe(wrapWithCommandFrontmatter(name, cmd.content));
      expect(actual.startsWith(`---\nname: ${name}\ndescription: `)).toBe(true);
    }

    const skillsDir = path.join(tmpDir, ".qoder", "skills");
    const actualSkillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(actualSkillDirs).toEqual(
      [...expectedSkills.map((s) => s.name), ...BUNDLED_SKILL_NAMES].sort(),
    );
    for (const skill of expectedSkills) {
      const filePath = path.join(skillsDir, skill.name, "SKILL.md");
      expect(fs.readFileSync(filePath, "utf-8")).toBe(skill.content);
    }
    expect(fs.existsSync(path.join(skillsDir, BUNDLED_REFERENCE))).toBe(true);

    expect(actualSkillDirs).not.toContain("phronia-finish-work");
    expect(actualSkillDirs).not.toContain("phronia-continue");
    expect(actualSkillDirs).not.toContain("phronia-start");
  });

  it("configurePlatform('qoder') does not include compiled artifacts", async () => {
    await configurePlatform("qoder", tmpDir);

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else files.push(entry.name);
      }
      return files;
    };

    const allFiles = walk(path.join(tmpDir, ".qoder"));
    for (const file of allFiles) {
      expect(file).not.toMatch(/\.js$/);
      expect(file).not.toMatch(/\.d\.ts$/);
      expect(file).not.toMatch(/\.js\.map$/);
      expect(file).not.toMatch(/\.d\.ts\.map$/);
    }
  });

  it("configurePlatform('grok') writes flat commands and .grok agents", async () => {
    await configurePlatform("grok", tmpDir);

    expect(
      fs.existsSync(path.join(tmpDir, ".grok", "commands", "phronia-start.md")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "commands", "phronia-continue.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "commands", "phronia", "start.md"),
      ),
    ).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".agents", "skills"))).toBe(false);

    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "skills", "phronia-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "agents", "phronia-implement.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".grok", "agents", "phronia-check.md")),
    ).toBe(true);
    const researchAgentPath = path.join(
      tmpDir,
      ".grok",
      "agents",
      "phronia-research.md",
    );
    expect(fs.existsSync(researchAgentPath)).toBe(true);
    expect(fs.readFileSync(researchAgentPath, "utf-8")).not.toContain(
      "Load Phronia Context First",
    );
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".grok", "agents", "phronia-implement.md"),
        "utf-8",
      ),
    ).toContain("Load Phronia Context First");

    const templates = collectPlatformTemplates("grok");
    expect(templates?.has(".grok/commands/phronia-start.md")).toBe(true);
    expect(templates?.has(".grok/commands/phronia/start.md")).toBe(false);
    expect(
      [...(templates?.keys() ?? [])].some((key) =>
        key.startsWith(".agents/skills/"),
      ),
    ).toBe(false);
    expect(templates?.has(".grok/agents/phronia-implement.md")).toBe(true);
    expect(templates?.has(".grok/agents/phronia-research.md")).toBe(true);
  });

  it("configurePlatform('snow') writes class-1 inject hooks, skills, commands, and agents", async () => {
    await configurePlatform("snow", tmpDir);

    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "skills", "phronia-check", "SKILL.md"),
      ),
    ).toBe(true);
    // hasHooks=true → phronia-start is filtered out (session inject replaces it)
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "skills", "phronia-start", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "commands", "phronia-start.json"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "commands", "phronia-continue.json"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "commands", "phronia-finish-work.json"),
      ),
    ).toBe(true);

    const continueCmd = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "commands", "phronia-continue.json"),
        "utf-8",
      ),
    ) as { type: string; command: string; location: string };
    expect(continueCmd.type).toBe("prompt");
    expect(continueCmd.location).toBe("project");
    expect(continueCmd.command).toContain(".phronia");

    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "agents", "phronia-implement.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".snow", "agents", "phronia-check.md")),
    ).toBe(true);
    const researchAgentPath = path.join(
      tmpDir,
      ".snow",
      "agents",
      "phronia-research.md",
    );
    expect(fs.existsSync(researchAgentPath)).toBe(true);
    // class-1: neither research nor implement ships class-2 pull prelude
    expect(fs.readFileSync(researchAgentPath, "utf-8")).not.toContain(
      "Load Phronia Context First",
    );
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "agents", "phronia-implement.md"),
        "utf-8",
      ),
    ).not.toContain("Load Phronia Context First");
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "agents", "phronia-implement.md"),
        "utf-8",
      ),
    ).toContain("filesystem-read");
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "agents", "phronia-implement.md"),
        "utf-8",
      ),
    ).toContain("beforeSubAgentStart");

    // Native Snow projects can legitimately contain any of these directories;
    // only Phronia-owned files recorded in the manifest count as configured.
    const emptyDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "phronia-snow-det-"),
    );
    try {
      fs.mkdirSync(path.join(emptyDir, ".snow"), { recursive: true });
      fs.writeFileSync(path.join(emptyDir, ".snow", "settings.json"), "{}");
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
      fs.mkdirSync(path.join(emptyDir, ".snow", "commands"), { recursive: true });
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
      fs.mkdirSync(path.join(emptyDir, ".snow", "agents"), { recursive: true });
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
      fs.mkdirSync(path.join(emptyDir, ".snow", "skills"), { recursive: true });
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    const templates = collectPlatformTemplates("snow");
    expect(templates?.has(".snow/commands/phronia-start.json")).toBe(false);
    expect(templates?.has(".snow/skills/phronia-start/SKILL.md")).toBe(false);
    expect(templates?.has(".snow/commands/phronia-continue.json")).toBe(true);
    expect(templates?.has(".snow/agents/phronia-implement.md")).toBe(true);
    expect(templates?.has(".snow/agents/phronia-research.md")).toBe(true);
    expect(templates?.has(".snow/sub-agents.phronia.json")).toBe(false);
    expect(templates?.has(".snow/hooks/onSessionStart.json")).toBe(true);
    expect(templates?.has(".snow/hooks/onUserMessage.json")).toBe(true);
    expect(templates?.has(".snow/hooks/beforeSubAgentStart.json")).toBe(true);
    expect(templates?.has(".snow/hooks/write-phronia-context.py")).toBe(true);
    expect(templates?.has(".snow/SNOW.md")).toBe(true);

    const sessionHook = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "onSessionStart.json"),
      "utf-8",
    );
    const userHook = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "onUserMessage.json"),
      "utf-8",
    );
    const subHook = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "beforeSubAgentStart.json"),
      "utf-8",
    );
    expect(sessionHook).toContain("write-phronia-context.py session");
    expect(userHook).toContain("write-phronia-context.py user");
    expect(subHook).toContain("write-phronia-context.py subagent");

    const hookPy = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "write-phronia-context.py"),
      "utf-8",
    );
    expect(hookPy).toContain("PHRONIA_SNOW_HOOK_MODE");
    expect(hookPy).toContain("_agent_type");
    expect(hookPy).toContain("subagent-spawn");
    expect(hookPy).toContain("context_only");
    expect(hookPy).toContain("COMPACT_MAX_BYTES");
    expect(hookPy).toContain("SNOW_CWD");
    expect(hookPy).toContain("sessionId");
    // Assembly lives in the core CLI; the hook only maps the Snow event.
    expect(hookPy).toContain("_call_core");
    expect(hookPy).not.toContain("build_context");
    expect(hookPy).not.toContain("get_context.py");
    // CodeRabbit hardening: short child timeout, session isolation, UTF-8 bytes, full log preserve
    expect(hookPy).toContain("timeout=10");
    expect(hookPy).not.toContain("timeout=15");
    expect(hookPy).not.toContain("st_mtime");
    expect(hookPy).toContain('encoded = text.encode("utf-8")');
    expect(hookPy).toContain('_call_core(repo, "session-start"');

    const snowGuide = fs.readFileSync(
      path.join(tmpDir, ".snow", "SNOW.md"),
      "utf-8",
    );
    expect(snowGuide).toContain("Do not use legacy sub-agent JSON merge files");
    expect(snowGuide).toContain("class-1 hook inject");
    expect(snowGuide.toLowerCase()).not.toContain("snocli");
    expect(snowGuide.toLowerCase()).not.toContain("snow-cli");
    expect(snowGuide).not.toContain("sub-agents.phronia.json");
    expect(snowGuide).toContain("Session identity");
    expect(snowGuide).toContain("SNOW_SESSION_ID");
    expect(snowGuide).toContain("PHRONIA_CONTEXT_ID");

    const implementAgent = fs.readFileSync(
      path.join(tmpDir, ".snow", "agents", "phronia-implement.md"),
      "utf-8",
    );
    expect(implementAgent.toLowerCase()).not.toContain("snocli");
    expect(implementAgent.toLowerCase()).not.toContain("snow-cli");
    expect(implementAgent).toContain("auto-loaded from");
    // class-1: no class-2 pull-based prelude text
    expect(implementAgent).not.toContain(
      "This platform does NOT auto-inject task context via hook",
    );
    expect(implementAgent).toContain("no class-2 pull prelude");
    expect(implementAgent).toContain("filesystem-read");
    expect(implementAgent).toContain("terminal-execute");

    expect(
      fs.existsSync(path.join(tmpDir, ".snow", "sub-agents.phronia.json")),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(tmpDir, ".snow", "hooks", "onSessionStart.json")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "hooks", "beforeSubAgentStart.json"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "hooks", "write-phronia-context.py"),
      ),
    ).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".snow", "SNOW.md"))).toBe(true);
    expect(
      fs.readFileSync(path.join(tmpDir, ".snow", "SNOW.md"), "utf-8"),
    ).toContain("class-1");

    expect(AI_TOOLS.snow.templateContext.hasHooks).toBe(true);
    expect(AI_TOOLS.snow.hasPythonHooks).toBe(true);
    expect(getManagedPaths("snow")).not.toContain(
      ".snow/sub-agents.phronia.json",
    );
  });

  it("configurePlatform('dsh') writes shared + dsh-private skills, role skills, and the operator guide", async () => {
    await configurePlatform("dsh", tmpDir);

    // hasHooks=false → phronia-start stays as a user-invocable dsh skill
    expect(
      fs.existsSync(
        path.join(tmpDir, ".dsh", "skills", "phronia-start", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".dsh", "skills", "phronia-continue", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".dsh", "skills", "phronia-finish-work", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".dsh", "skills", "phronia-start", "SKILL.md"),
        "utf-8",
      ),
    ).toContain("--platform dsh");

    // Child-only role skills use the phronia-agent-<role> name.
    for (const role of ["implement", "check", "research"]) {
      const skillPath = path.join(
        tmpDir,
        ".dsh",
        "skills",
        `phronia-agent-${role}`,
        "SKILL.md",
      );
      expect(fs.existsSync(skillPath), `missing ${skillPath}`).toBe(true);
      const content = fs.readFileSync(skillPath, "utf-8");
      expect(content).toContain(`name: phronia-agent-${role}`);
      expect(content).toContain("user-invocable: false");
      expect(content).toContain("child-agent-only");
      expect(content).toContain("## Recursion Guard");
      if (role === "research") {
        // Research keeps its standalone persistence protocol, no pull prelude.
        expect(content).not.toContain(
          "## Required: Load Phronia Context First",
        );
        expect(content).toContain("Persist");
      } else {
        expect(content).toContain("## Required: Load Phronia Context First");
        expect(content).toContain(`${role}.jsonl`);
      }
    }

    // Shared workflow skills land in .agents/skills/, entry skills stay private
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "phronia-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "phronia-start", "SKILL.md"),
      ),
    ).toBe(false);

    expect(
      fs.readFileSync(path.join(tmpDir, ".dsh", "DSH.md"), "utf-8"),
    ).toContain("class-2");

    // No hooks/settings/declarative agents — dsh ships no such project surface.
    expect(fs.existsSync(path.join(tmpDir, ".dsh", "settings.json"))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(tmpDir, ".dsh", "hooks"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".dsh", "agents"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".dsh", "config.toml"))).toBe(false);

    expect(AI_TOOLS.dsh.templateContext.hasHooks).toBe(false);
    expect(AI_TOOLS.dsh.hasPythonHooks).toBe(false);
    expect(AI_TOOLS.dsh.supportsAgentSkills).toBe(true);
  });

  it("configurePlatform('zcode') writes only .zcode-owned skills", async () => {
    await configurePlatform("zcode", tmpDir);

    const expectedPrivateSkills = resolveSkills(AI_TOOLS.zcode.templateContext);
    const expectedCheck = expectedPrivateSkills.find(
      (skill) => skill.name === "phronia-check",
    );
    if (!expectedCheck) {
      throw new Error("Expected ZCode private skills to include phronia-check");
    }

    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "commands", "phronia", "start.md"),
      ),
    ).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".agents", "skills"))).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "phronia-start", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "phronia-continue", "SKILL.md"),
      ),
    ).toBe(false);

    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "skills", "phronia-start", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "skills", "phronia-continue", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(
          tmpDir,
          ".zcode",
          "skills",
          "phronia-finish-work",
          "SKILL.md",
        ),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "skills", "phronia-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".zcode", "skills", "phronia-check", "SKILL.md"),
        "utf-8",
      ),
    ).toBe(replacePythonCommandLiterals(expectedCheck.content));
    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "agents", "phronia-implement.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".zcode", "agents", "phronia-check.md")),
    ).toBe(true);
    const researchAgentPath = path.join(
      tmpDir,
      ".zcode",
      "agents",
      "phronia-research.md",
    );
    expect(fs.existsSync(researchAgentPath)).toBe(true);
    const implementAgent = fs.readFileSync(
      path.join(tmpDir, ".zcode", "agents", "phronia-implement.md"),
      "utf-8",
    );
    expect(implementAgent).toContain("Phronia Context Loading Protocol");
    expect(implementAgent).toContain("<!-- phronia-hook-injected -->");
    expect(implementAgent).not.toContain("Load Phronia Context First");
    expect(fs.readFileSync(researchAgentPath, "utf-8")).not.toContain(
      "Load Phronia Context First",
    );

    const generatedConfig = JSON.parse(
      readConfiguredFile(tmpDir, ".zcode/config.json"),
    ) as {
      plugins?: {
        dirs?: string[];
        enabledPlugins?: Record<string, boolean>;
      };
      hooks?: unknown;
    };
    expect(generatedConfig.plugins?.dirs).toEqual([
      path.join(tmpDir, ".zcode", "plugins", "phronia"),
    ]);
    expect(generatedConfig.plugins?.enabledPlugins?.["phronia@inline"]).toBe(
      true,
    );
    // The plugin owns the hooks; keeping workspace hooks here would double-run.
    expect(generatedConfig.hooks).toBeUndefined();
    expect(
      fs.existsSync(
        path.join(
          tmpDir,
          ".zcode",
          "plugins",
          "phronia",
          ".zcode-plugin",
          "plugin.json",
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "bridge", "phronia-zcode-bridge.mjs"),
      ),
    ).toBe(false);

    const templates = collectPlatformTemplates("zcode");
    expect(templates?.has(".zcode/config.json")).toBe(false);
    expect(templates?.has(".zcode/plugins/phronia/hooks/hooks.json")).toBe(
      true,
    );
    expect(templates?.has(".zcode/commands/phronia/start.md")).toBe(false);
    expect(
      [...(templates?.keys() ?? [])].some((key) =>
        key.startsWith(".agents/skills/"),
      ),
    ).toBe(false);
    expect(templates?.has(".agents/skills/phronia-start/SKILL.md")).toBe(false);
    expect(templates?.has(".agents/skills/phronia-continue/SKILL.md")).toBe(
      false,
    );
    expect(templates?.has(".agents/skills/phronia-check/SKILL.md")).toBe(false);
    expect(templates?.has(".zcode/skills/phronia-start/SKILL.md")).toBe(false);
    expect(templates?.has(".zcode/skills/phronia-continue/SKILL.md")).toBe(
      false,
    );
    expect(templates?.has(".zcode/skills/phronia-finish-work/SKILL.md")).toBe(
      false,
    );
    expect(templates?.has(".zcode/skills/phronia-check/SKILL.md")).toBe(true);
    expect(templates?.has(".zcode/skills/phronia-meta/SKILL.md")).toBe(true);
    expect(templates?.has(".zcode/agents/phronia-implement.md")).toBe(true);
    expect(templates?.has(".zcode/agents/phronia-check.md")).toBe(true);
    expect(templates?.has(".zcode/agents/phronia-research.md")).toBe(true);
    expect(templates?.get(".zcode/agents/phronia-implement.md")).toContain(
      "Phronia Context Loading Protocol",
    );
    expect(templates?.get(".zcode/agents/phronia-implement.md")).not.toContain(
      "Load Phronia Context First",
    );
    expect(templates?.get(".zcode/agents/phronia-research.md")).not.toContain(
      "Load Phronia Context First",
    );
  });

  it("configurePlatform('codebuddy') creates .codebuddy directory", async () => {
    await configurePlatform("codebuddy", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".codebuddy"))).toBe(true);
  });

  it("configurePlatform('codebuddy') writes all command templates from common source", async () => {
    await configurePlatform("codebuddy", tmpDir);

    const expected = resolveCommands(AI_TOOLS.codebuddy.templateContext);
    const commandsDir = path.join(tmpDir, ".codebuddy", "commands", "phronia");
    expect(fs.existsSync(commandsDir)).toBe(true);

    const actualFiles = fs
      .readdirSync(commandsDir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(".md", ""))
      .sort();

    expect(actualFiles).toEqual(expected.map((c) => c.name).sort());

    for (const cmd of expected) {
      const content = fs.readFileSync(
        path.join(commandsDir, `${cmd.name}.md`),
        "utf-8",
      );
      expect(content).toBe(cmd.content);
    }
  });

  it("configurePlatform('codebuddy') does not include compiled artifacts", async () => {
    await configurePlatform("codebuddy", tmpDir);

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else files.push(entry.name);
      }
      return files;
    };

    const allFiles = walk(path.join(tmpDir, ".codebuddy"));
    for (const file of allFiles) {
      expect(file).not.toMatch(/\.js$/);
      expect(file).not.toMatch(/\.d\.ts$/);
      expect(file).not.toMatch(/\.js\.map$/);
      expect(file).not.toMatch(/\.d\.ts\.map$/);
    }
  });

  it("configurePlatform('copilot') creates .github/copilot hooks", async () => {
    await configurePlatform("copilot", tmpDir);

    expect(fs.existsSync(path.join(tmpDir, ".github", "copilot"))).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".github", "copilot", "hooks")),
    ).toBe(true);

    const expectedHooks = getAllCopilotHooks();
    for (const hook of expectedHooks) {
      const hookPath = path.join(
        tmpDir,
        ".github",
        "copilot",
        "hooks",
        hook.name,
      );
      expect(fs.existsSync(hookPath)).toBe(true);
      expect(fs.readFileSync(hookPath, "utf-8")).toBe(
        replacePythonCommandLiterals(hook.content),
      );
    }
  });

  it("configurePlatform('copilot') writes prompts + skills", async () => {
    await configurePlatform("copilot", tmpDir);

    // Prompts (commands)
    const promptsDir = path.join(tmpDir, ".github", "prompts");
    expect(fs.existsSync(promptsDir)).toBe(true);
    const promptFiles = fs
      .readdirSync(promptsDir)
      .filter((f) => f.endsWith(".prompt.md"));
    expect(promptFiles.length).toBe(
      resolveCommands(AI_TOOLS.copilot.templateContext).length,
    );

    // Skills
    const skillsDir = path.join(tmpDir, ".github", "skills");
    expect(fs.existsSync(skillsDir)).toBe(true);
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    expect(skillDirs.length).toBe(
      resolveSkills(AI_TOOLS.copilot.templateContext).length +
        resolveBundledSkills(AI_TOOLS.copilot.templateContext).filter((file) =>
          file.relativePath.endsWith("/SKILL.md"),
        ).length,
    );
  });

  it("configurePlatform('copilot') writes both tracked and discovery hooks config", async () => {
    await configurePlatform("copilot", tmpDir);

    const expected = resolvePlaceholders(getCopilotHooksConfig());
    const tracked = path.join(tmpDir, ".github", "copilot", "hooks.json");
    const discovery = path.join(tmpDir, ".github", "hooks", "trellis.json");

    expect(fs.existsSync(tracked)).toBe(true);
    expect(fs.existsSync(discovery)).toBe(true);
    expect(fs.readFileSync(tracked, "utf-8")).toBe(expected);
    expect(fs.readFileSync(discovery, "utf-8")).toBe(expected);
  });

  it("claude-code configuration includes commands directory", async () => {
    await configurePlatform("claude-code", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".claude", "commands"))).toBe(true);
  });

  it("claude-code configuration includes settings.json", async () => {
    await configurePlatform("claude-code", tmpDir);
    const settingsPath = path.join(tmpDir, ".claude", "settings.json");
    expect(fs.existsSync(settingsPath)).toBe(true);
    // Should be valid JSON
    const content = fs.readFileSync(settingsPath, "utf-8");
    const settings = JSON.parse(content);
    expect(settings).not.toHaveProperty("statusLine");
    expect(
      fs.existsSync(path.join(tmpDir, ".claude", "hooks", "statusline.py")),
    ).toBe(false);
  });

  it("claude-code default settings.json is byte-identical to the resolved template (statusline off)", async () => {
    await configurePlatform("claude-code", tmpDir, { withStatusline: false });
    const content = fs.readFileSync(
      path.join(tmpDir, ".claude", "settings.json"),
      "utf-8",
    );
    expect(content).toBe(resolvePlaceholders(claudeSettingsTemplate));
    expect(content).not.toContain("statusLine");
  });

  it("claude-code with statusline opt-in installs statusline.py and statusLine settings entry", async () => {
    await configurePlatform("claude-code", tmpDir, { withStatusline: true });

    const hookPath = path.join(tmpDir, ".claude", "hooks", "statusline.py");
    expect(fs.existsSync(hookPath)).toBe(true);
    expect(fs.readFileSync(hookPath, "utf-8")).toBe(
      replacePythonCommandLiterals(getStatuslineHook()),
    );

    const content = fs.readFileSync(
      path.join(tmpDir, ".claude", "settings.json"),
      "utf-8",
    );
    expect(content).not.toContain("{{PYTHON_CMD}}");
    const settings = JSON.parse(content) as Record<string, unknown>;
    expect(settings.statusLine).toEqual({
      type: "command",
      command: replacePythonCommandLiterals(
        "python3 .claude/hooks/statusline.py",
      ),
    });
    // statusLine is appended at the END — byte-parity with update's
    // preserveExistingClaudeStatusLine (parse → assign → stringify), so a
    // fresh opted-in project shows zero settings.json diff on update
    expect(Object.keys(settings)).toEqual([
      "env",
      "hooks",
      "enabledPlugins",
      "statusLine",
    ]);
    // Everything besides statusLine is unchanged from the default template
    const expected = JSON.parse(
      resolvePlaceholders(claudeSettingsTemplate),
    ) as Record<string, unknown>;
    expect(settings.env).toEqual(expected.env);
    expect(settings.hooks).toEqual(expected.hooks);
    expect(settings.enabledPlugins).toEqual(expected.enabledPlugins);
  });

  it("withStatusline option leaves all other platforms unaffected", async () => {
    for (const id of PLATFORM_IDS) {
      if (id === "claude-code") continue;
      await configurePlatform(id, tmpDir, { withStatusline: true });
    }

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...walk(full));
        } else {
          files.push(full);
        }
      }
      return files;
    };

    for (const file of walk(tmpDir)) {
      expect(path.basename(file)).not.toBe("statusline.py");
      if (path.basename(file) === "settings.json") {
        expect(JSON.parse(fs.readFileSync(file, "utf-8"))).not.toHaveProperty(
          "statusLine",
        );
      }
    }
  });

  it("cursor configuration includes commands directory", async () => {
    await configurePlatform("cursor", tmpDir);
    expect(fs.existsSync(path.join(tmpDir, ".cursor", "commands"))).toBe(true);
  });

  it("configurePlatform('droid') creates .factory/commands/trellis directory", async () => {
    await configurePlatform("droid", tmpDir);
    expect(
      fs.existsSync(path.join(tmpDir, ".factory", "commands", "phronia")),
    ).toBe(true);
  });

  it("droid configuration writes commands + skills", async () => {
    await configurePlatform("droid", tmpDir);
    // Commands (plain md, no frontmatter). Droid is agent-capable → no start.md.
    const startPath = path.join(
      tmpDir,
      ".factory",
      "commands",
      "phronia",
      "start.md",
    );
    expect(fs.existsSync(startPath)).toBe(false);
    const finishPath = path.join(
      tmpDir,
      ".factory",
      "commands",
      "phronia",
      "finish-work.md",
    );
    expect(fs.existsSync(finishPath)).toBe(true);
    const continuePath = path.join(
      tmpDir,
      ".factory",
      "commands",
      "phronia",
      "continue.md",
    );
    expect(fs.existsSync(continuePath)).toBe(true);
    // Skills (SKILL.md with frontmatter)
    const skillPath = path.join(
      tmpDir,
      ".factory",
      "skills",
      "phronia-check",
      "SKILL.md",
    );
    expect(fs.existsSync(skillPath)).toBe(true);
    const content = fs.readFileSync(skillPath, "utf-8");
    expect(content.startsWith("---\n")).toBe(true);
    expect(content).toContain("name: phronia-check");
  });

  it("configurePlatform('pi') creates extension-backed Pi assets", async () => {
    await configurePlatform("pi", tmpDir);

    expect(fs.existsSync(path.join(tmpDir, ".pi", "settings.json"))).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".pi", "prompts", "phronia-finish-work.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "prompts", "phronia-continue.md")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "prompts", "phronia-start.md")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "phronia-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".agents", "skills", BUNDLED_REFERENCE)),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", SPEC_BOOTSTRAP_REFERENCE),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "agents", "phronia-implement.md")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "agents", "phronia-check.md")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "agents", "phronia-research.md")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".pi", "extensions", "phronia", "index.ts"),
      ),
    ).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".pi", "hooks"))).toBe(false);

    const extension = fs.readFileSync(
      path.join(tmpDir, ".pi", "extensions", "phronia", "index.ts"),
      "utf-8",
    );
    expect(extension).toContain("registerTool?.({");
    expect(extension).toContain('name: "trellis_subagent"');
    expect(extension).toContain('pi.on?.("session_start"');
    expect(extension).toContain('pi.on?.("tool_call"');
    expect(extension).toContain("ctx?.sessionManager?.getSessionId");
    expect(extension).toContain("PHRONIA_PI_CLI_JS");
    expect(extension).toContain("function formatPiOutput");
    expect(extension).toContain('"## Phronia Agent Definition"');
    expect(extension).toContain("ctx?.ui?.notify?.(");
    expect(extension).toContain("systemPrompt:");
    expect(extension).toContain("isTrellisAgent(root, agentName)");
    expect(extension).not.toContain("message: buildTrellisContext");
    expect(extension).not.toContain('message:\n      "Phronia project context');
    expect(extension).not.toContain("persistent: true");
    expect(extension).not.toContain(
      '["--mode", "json", "-p", "--no-session", toPiPromptArgument(prompt)]',
    );
    // Pi must not install or reference Python hook files under .pi/ (the
    // existence check on .pi/hooks above already covers installation; this
    // guards that the extension never references a hook by .pi-prefixed path).
    expect(extension).not.toContain(".pi/hooks");
    expect(extension).not.toContain("inject-workflow-state.py");
    expect(extension).not.toContain("inject-subagent-context.py");
    expect(extension).not.toContain("session-start.py");
    // get_context.py is allowed: it lives in .phronia/scripts/ and is the
    // shared session-overview script invoked by every platform's hook.

    const settings = JSON.parse(
      fs.readFileSync(path.join(tmpDir, ".pi", "settings.json"), "utf-8"),
    ) as {
      skills?: string[];
      packages?: (
        | string
        | {
            source?: string;
            extensions?: unknown[];
            skills?: unknown[];
            prompts?: unknown[];
            themes?: unknown[];
          }
      )[];
    };
    expect(settings.skills).toBeUndefined();
  });

  it("configurePlatform('pi') writes tracked templates exactly", async () => {
    await configurePlatform("pi", tmpDir);

    const settings = getPiSettings();
    expect(
      fs.readFileSync(path.join(tmpDir, ".pi", settings.targetPath), "utf-8"),
    ).toBe(resolvePlaceholders(settings.content));

    expect(
      fs.readFileSync(
        path.join(tmpDir, ".pi", "extensions", "phronia", "index.ts"),
        "utf-8",
      ),
    ).toBe(replacePythonCommandLiterals(getPiExtensionTemplate()));

    for (const agent of getPiAgents()) {
      const content = fs.readFileSync(
        path.join(tmpDir, ".pi", "agents", `${agent.name}.md`),
        "utf-8",
      );
      if (["phronia-implement", "phronia-check"].includes(agent.name)) {
        expect(content).toContain("Required: Load Phronia Context First");
      } else {
        expect(content).toBe(replacePythonCommandLiterals(agent.content));
      }
    }
  });

  it("collectPlatformTemplates('pi') maps prompts, skills, agents, extension, and settings", () => {
    const templates = collectPlatformTemplates("pi");
    expect(templates).toBeInstanceOf(Map);
    expect(templates?.get(".pi/prompts/phronia-start.md")).toBeDefined();
    expect(templates?.get(".pi/prompts/phronia-finish-work.md")).toBeDefined();
    expect(templates?.get(".pi/prompts/phronia-continue.md")).toBeDefined();
    expect(
      templates?.get(".agents/skills/phronia-check/SKILL.md"),
    ).toBeDefined();
    expect(
      templates?.get(
        ".agents/skills/phronia-meta/references/local-architecture/overview.md",
      ),
    ).toBeDefined();
    expect(
      templates?.get(
        ".agents/skills/phronia-spec-bootstrap/references/spec-writing.md",
      ),
    ).toBeDefined();
    expect(templates?.get(".pi/agents/phronia-implement.md")).toContain(
      "Required: Load Phronia Context First",
    );
    expect(templates?.get(".pi/extensions/phronia/index.ts")).toBe(
      replacePythonCommandLiterals(getPiExtensionTemplate()),
    );
    expect(templates?.get(".pi/settings.json")).toBe(
      resolvePlaceholders(getPiSettings().content),
    );
  });

  it("collectPlatformTemplates('droid') maps commands under .factory/commands/phronia/", () => {
    const templates = collectPlatformTemplates("droid");
    expect(templates).toBeInstanceOf(Map);
    // Droid is agent-capable → start.md not emitted.
    expect(
      templates?.get(".factory/commands/phronia/start.md"),
    ).toBeUndefined();
    expect(
      templates?.get(".factory/commands/phronia/finish-work.md"),
    ).toBeDefined();
    expect(
      templates?.get(".factory/commands/phronia/continue.md"),
    ).toBeDefined();
  });

  it("does not throw for any platform", async () => {
    for (const id of PLATFORM_IDS) {
      const platformDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `phronia-cfg-${id}-`),
      );
      try {
        setWriteMode("force");
        await expect(configurePlatform(id, platformDir)).resolves.not.toThrow();
      } finally {
        fs.rmSync(platformDir, { recursive: true, force: true });
      }
    }
  });

  it("collectPlatformTemplates('codex') resolves placeholders in hooks.json", () => {
    const templates = collectPlatformTemplates("codex");
    expect(templates).toBeInstanceOf(Map);
    expect(templates?.get(".codex/hooks.json")).toBe(
      resolvePlaceholders(getCodexHooksConfig()),
    );
  });

  it("codex hooks.json template keeps PYTHON_CMD placeholder", () => {
    const rawTemplate = getCodexHooksConfig();
    expect(rawTemplate).toContain(
      "{{PYTHON_CMD}} -X utf8 .codex/hooks/phronia-hook.py --event user-prompt --platform codex",
    );
  });

  it("cursor hooks.json matches both documented and native subagent tool names", () => {
    const hooksConfig = JSON.parse(getCursorHooksConfig()) as {
      hooks: { preToolUse: { matcher: string }[] };
    };

    expect(hooksConfig.hooks.preToolUse[0].matcher).toBe("Task|Subagent");
  });

  it("collectPlatformTemplates('copilot') includes tracked + discovery hooks config", () => {
    const templates = collectPlatformTemplates("copilot");
    expect(templates).toBeInstanceOf(Map);
    // Copilot is agent-capable → start.prompt.md not emitted.
    expect(templates?.get(".github/prompts/start.prompt.md")).toBeUndefined();
    expect(
      templates?.get(".github/prompts/finish-work.prompt.md"),
    ).toBeDefined();
    expect(templates?.get(".github/prompts/continue.prompt.md")).toBeDefined();
    expect(templates?.get(".github/copilot/hooks.json")).toBe(
      resolvePlaceholders(getCopilotHooksConfig()),
    );
    expect(templates?.get(".github/hooks/trellis.json")).toBe(
      resolvePlaceholders(getCopilotHooksConfig()),
    );
  });

  it("copilot hooks.json template keeps PYTHON_CMD placeholder", () => {
    const rawTemplate = getCopilotHooksConfig();
    expect(rawTemplate).toContain(
      "{{PYTHON_CMD}} .github/copilot/hooks/phronia-hook.py --event session-start --platform copilot",
    );
  });
});
