/**
 * DeepSeek Harness (dsh) configurator.
 *
 * dsh is a class-2 pull-based platform (agentCapable, no shipped
 * session-start hook, no project-level hooks/settings Phronia may write).
 * The dsh agent loads skills by name through its skill-loader tool and
 * discovers them from the project roots `<projectRoot>/.dsh/skills`
 * (rank 100) and `<projectRoot>/.agents/skills` (rank 200). Output paths:
 * - `.agents/skills/` — workflow + bundled skills, written via the NEUTRAL
 *   resolver so the files stay byte-identical to Codex/Gemini/Pi/Kimi
 *   writes into the same shared root.
 * - `.dsh/skills/` — dsh-private user-invocable entry skills
 *   (`phronia-start` / `phronia-continue` / `phronia-finish-work`) plus the
 *   child-only role skills (`phronia-agent-{implement,check,research}`),
 *   platform-resolved (`--platform dsh`, `phronia-<name>` skill refs), in
 *   dsh's own highest-rank project skill root.
 * - `.dsh/DSH.md` — operator guide; also gives the platform a
 *   configDir-owned tracked file so `phronia platforms` / `uninstall`
 *   can detect and scope dsh.
 *
 * dsh dispatches implement/check/research as native sub-agents. The role
 * skills are child-only (`user-invocable: false`), carry a recursion guard,
 * and implement/check add the shared pull-based prelude so the child loads
 * task context itself. dsh writes no `.dsh/hooks`, `.dsh/settings.json`,
 * `.dsh/config.toml`, or `.dsh/agents` — dsh has no such project surface.
 */

import { AI_TOOLS } from "../types/ai-tools.js";
import { getAllAgents, getDshGuide } from "../templates/dsh/index.js";
import {
  applyPullBasedPreludeMarkdown,
  collectSkillTemplates,
  resolveAllAsSkills,
  resolveBundledSkills,
  resolveSkillsNeutral,
  type AgentContent,
} from "./shared.js";

/**
 * Command templates that become user-invocable dsh skills
 * (`phronia-start` / `phronia-continue` / `phronia-finish-work`). dsh has
 * no slash-command palette, so the session-boundary commands are delivered
 * as SKILL.md files in `.dsh/skills/`.
 */
const DSH_COMMAND_SKILL_NAMES = new Set([
  "phronia-start",
  "phronia-continue",
  "phronia-finish-work",
]);

/** Session-boundary commands resolved as dsh skills (dsh-private root, so
 *  platform-specific `{{CLI_FLAG}}` / `{{CMD_REF}}` resolution is correct). */
function resolveDshCommandSkills(): ReturnType<typeof resolveAllAsSkills> {
  const ctx = AI_TOOLS.dsh.templateContext;
  return resolveAllAsSkills(ctx).filter((skill) =>
    DSH_COMMAND_SKILL_NAMES.has(skill.name),
  );
}

/**
 * Child-only role skills rendered as `phronia-agent-<role>`.
 *
 * The template files are named `phronia-<role>.md` so
 * `applyPullBasedPreludeMarkdown` recognizes implement/check (research passes
 * through unchanged). The rendered skill name inserts the `agent-` segment so
 * a role skill cannot collide with the main-session `.agents/skills/
 * phronia-<name>` roots.
 */
function resolveDshRoleSkills(): AgentContent[] {
  return applyPullBasedPreludeMarkdown(getAllAgents()).map((agent) => ({
    name: agent.name.replace(/^phronia-/, "phronia-agent-"),
    content: agent.content,
  }));
}

/**
 * The dsh file set — written at init and diffed by `trellis update`.
 */
export function collectDshTemplates(): Map<string, string> {
  const ctx = AI_TOOLS.dsh.templateContext;
  const files = new Map<string, string>();

  // 1. Workflow + bundled skills → shared `.agents/skills/` (neutral
  //    rendering, byte-identical to Codex/Gemini/Pi/Kimi writes).
  for (const [filePath, content] of collectSkillTemplates(
    ".agents/skills",
    resolveSkillsNeutral(ctx),
    resolveBundledSkills(ctx),
  )) {
    files.set(filePath, content);
  }

  // 2. Commands-as-skills + child-only role skills → `.dsh/skills/`
  //    (dsh-native project root).
  for (const [filePath, content] of collectSkillTemplates(".dsh/skills", [
    ...resolveDshCommandSkills(),
    ...resolveDshRoleSkills(),
  ])) {
    files.set(filePath, content);
  }

  // 3. Operator guide → `.dsh/DSH.md`.
  files.set(".dsh/DSH.md", getDshGuide());

  return files;
}
