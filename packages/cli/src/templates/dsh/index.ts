/**
 * DeepSeek Harness (dsh) template module.
 *
 * dsh is a class-2 pull-based, skills-only platform:
 * - Workflow + bundled skills go to the shared `.agents/skills/` root via
 *   the neutral resolver (byte-identical to Codex/Gemini/Pi/Kimi writes).
 * - User-invocable entry points (`phronia-start` / `phronia-continue` /
 *   `phronia-finish-work`, loaded by the dsh agent through its skill-loader
 *   tool) live under `.dsh/skills/<name>/SKILL.md` — dsh's own highest-rank
 *   project skill root.
 * - Child-only role skills (`phronia-agent-{implement,check,research}`) live
 *   under the same `.dsh/skills/` root, rendered with the `user-invocable:
 *   false` frontmatter and a recursion guard. Implement/check carry the shared
 *   pull-based prelude; research keeps its standalone persistence protocol.
 * - Operator guide `.dsh/DSH.md`.
 *
 * dsh has no shipped session-start hook, so `phronia-start` is kept as a
 * user-invocable skill. dsh dispatches roles as native sub-agents; the role
 * skill is loaded by the child, not by a CLI agent id.
 */

import { createTemplateReader, type AgentTemplate } from "../template-utils.js";

const { readTemplate, listMdAgents } = createTemplateReader(
  import.meta.url,
  "templates/dsh",
);

/** Operator guide copied to `.dsh/DSH.md`. */
export function getDshGuide(): string {
  return readTemplate("DSH.md");
}

/**
 * Child-only role prompts (`phronia-implement` / `phronia-check` /
 * `phronia-research` template files). The rendered skill name adds the
 * `agent-` segment: `phronia-agent-<role>`.
 */
export function getAllAgents(): AgentTemplate[] {
  return listMdAgents();
}
