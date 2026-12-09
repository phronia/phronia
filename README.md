<p align="center">
<picture>
<source srcset="assets/phronia.png" media="(prefers-color-scheme: dark)">
<source srcset="assets/phronia.png" media="(prefers-color-scheme: light)">
<img src="assets/phronia.png" alt="Phronia Logo" width="500" style="image-rendering: -webkit-optimize-contrast; image-rendering: crisp-edges;">
</picture>
</p>

<p align="center">
<strong>An out-of-the-box engineering framework for AI coding.</strong><br/>
<sub>AI writes code fast, but every session it starts from scratch — no memory of your project, your conventions, or your team's requirements. Phronia persists specs, tasks, and memory into your repo, so any coding agent works to your engineering standards.</sub>
</p>

<p align="center">
<a href="./README_CN.md">简体中文</a> •
<a href="https://github.com/phronia/docs">Docs</a> •
<a href="#quick-start">Quick Start</a> •
<a href="./docs/platform-matrix.md">Platforms</a> •
<a href="#zcode-4x">ZCode 4.x</a>
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@phronia/cli"><img src="https://img.shields.io/npm/v/@phronia/cli.svg?style=flat-square&color=2563eb" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@phronia/cli"><img src="https://img.shields.io/npm/dw/@phronia/cli?style=flat-square&color=cb3837&label=downloads" alt="npm downloads" /></a>
<a href="https://github.com/phronia/phronia/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-16a34a.svg?style=flat-square" alt="license" /></a>
<a href="https://github.com/phronia/phronia/stargazers"><img src="https://img.shields.io/github/stars/phronia/phronia?style=flat-square&color=eab308" alt="stars" /></a>
<a href="https://github.com/phronia/phronia/issues"><img src="https://img.shields.io/github/issues/phronia/phronia?style=flat-square&color=e67e22" alt="open issues" /></a>
</p>

<p align="center">
<img src="assets/phronia-demo.gif" alt="Phronia workflow demo" width="100%">
</p>

## Why Phronia?

| Capability | What it changes |
| --- | --- |
| **Auto-injected specs** | Write conventions once in `.phronia/spec/`, then let Phronia inject the relevant context into each session instead of repeating yourself. |
| **Task-centered workflow** | Keep PRDs, implementation context, review context, and task status in `.phronia/tasks/` so AI work stays structured. |
| **Project memory** | Journals in `.phronia/workspace/` preserve what happened last time, so each new session starts with real context. |
| **Team-shared standards** | Specs live in the repo, so one person's hard-won workflow or rule can benefit the whole team. |
| **Multi-platform setup** | Bring the same Phronia structure to 22 AI coding platforms instead of rebuilding your workflow per tool. |

## Prerequisites

- **Node.js** >= 18
- **Python** >= 3.9

Phronia's hook shims force UTF-8 I/O themselves. You do not need to change the system locale or set `PYTHONUTF8` for the hooks to work.

## Quick Start

```bash
# 1. Install Phronia.
npm install -g @phronia/cli@latest

# 2. New project: initialize in your repo.
phronia init -u your-name

# 3. Or initialize only the platforms you actually use.
phronia init --cursor --opencode --codex -u your-name
```

Existing `.trellis/` project? Migrate without uninstalling the upstream CLI:

```bash
phronia adopt --dry-run
phronia adopt
```

## ZCode 4.x

ZCode 3.17.1–3.18.x silently ignored project plugin directories. ZCode 3.19.0
restored them, but only after the user trusts the plugin for that workspace.
ZCode 3.16.3 and older load them automatically.

The generated files are **per checkout and gitignored**. A fresh clone has no
`.zcode/config.json`, `.zcode/hooks/`, or `.zcode/plugins/`, so ZCode has
nothing to list until Phronia generates them on that machine.

1. Initialize or repair this checkout:

   ```bash
   # New project
   phronia init -u your-name

   # Existing project or fresh clone
   phronia update

   # Repair only the ZCode surface
   phronia doctor --platform zcode
   ```

2. In ZCode, open **Settings → Plugins → project/workspace view** and trust
   **phronia**. Trust is stored outside the repository; it applies to new
   sessions, not the session that is already open.

3. Start a new session. After the first prompt, Phronia writes
   `.phronia/.runtime/harness/zcode.json`. `phronia doctor --platform zcode`
   should then report the plugin path as confirmed.

4. On ZCode 3.17.1–3.18.x, project plugins are ignored by the host. Upgrade to
   3.19.0 or newer, or pin 3.16.3.

Do not commit `.zcode/config.json`, `.zcode/hooks/`, or `.zcode/plugins/`.
They contain machine-local paths and are regenerated per checkout.

## How to Use

The workflow is simple:

1. **Describe what you want** in natural language.
2. **Brainstorm** with the AI one question at a time until the PRD is clear, then implementation begins.
3. **Let it run** — the AI calls Phronia Implement and auto-checks the result against specs, lint, type-check, and tests.
4. **Type `/phronia:finish-work`** when the work is done or the session context fills up. Phronia archives the task and updates journals.

## How It Works

Phronia runs a 4-phase loop with auto-invoked skills and sub-agents:

1. **Plan** — `phronia-brainstorm` walks through requirements one question at a time and writes `prd.md`. Research-heavy items go to a `phronia-research` sub-agent. The result is curated specs + research files referenced from `implement.jsonl` / `check.jsonl`.
2. **Implement** — a `phronia-implement` sub-agent writes code from the PRD with the curated context auto-injected, no git commit.
3. **Verify** — a `phronia-check` sub-agent reviews the diff against specs and runs lint, type-check, and tests, self-fixing where it can.
4. **Finish** — a final check runs, then `phronia-update-spec` promotes new learnings back into `.phronia/spec/` so the next session starts smarter.

## Parallel Tasks and Coordinator Mode

Phronia can run several independent tasks side by side and land them serially.
The workflow is optional and builds on the same tasks, PRDs, worktrees, and
archive flow.

```bash
# Declare each task's surface in task.json: meta.parallel.touches / depends_on
phronia task parallel plan --explain     # which tasks can share a wave, and why
phronia task workspace ensure <ref>      # reuse-current | attach | create | refuse
phronia task commit <ref>                # commit inside the task worktree
phronia task integrate <ref>             # local rebase/verify/ff, or push + PR/MR
phronia task integrate --drain           # land a batch in FIFO order
```

Caveats:

- **One task, one branch, at most one worktree.** Sessions attach to a task's workspace; they do not create a second one. Phronia cannot move a running session, so when `workspace ensure` returns `create`, start a new session in the printed directory.
- **Unknown footprint = serial.** A task without `touches` / `relatedFiles` is scheduled alone rather than guessed into a batch.
- **Integrate is not archive.** Integrate records `meta.integration.outcome` (`landed` / `pushed` / …); `finish-work` archives afterwards. Archiving refuses a dirty worktree or a clean-but-unlanded one, and removes a landed worktree automatically.
- **Locks are repository-local.** The integration lock and workspace claim are shared by the worktrees of one repository (one object database); they are not cross-machine locks. Team projects should use remote mode and the forge's merge queue. Phronia never merges remotely.
- **Coordinator mode is gated.** `phronia task parallel dispatch --batch <id>` only emits a manifest; your harness spawns the sub-agents. It requires parallel sub-agents with per-task workspaces — Claude Code is the only verified candidate today. Codex and ZCode fall back to multi-session (one window/worktree per task) or serial; unverified platforms are unsupported. Run `phronia task parallel status --json` to see the gate.

## Supported Platforms

Phronia installs per-platform skills, commands, agents, and hooks. See
[`docs/platform-matrix.md`](./docs/platform-matrix.md) for the capability
matrix across the 22 configured platforms.

## FAQ

<details>
<summary><strong>How is Phronia different from <code>CLAUDE.md</code>, <code>AGENTS.md</code>, or <code>.cursorrules</code>?</strong></summary>

Those files are useful entry points, but they tend to become monolithic. Phronia adds scoped specs, task PRDs, workflow gates, workspace memory, and platform-aware generated files around them.

</details>

<details>
<summary><strong>Is Phronia only for Claude Code?</strong></summary>

No. Phronia is a project layer that works across multiple coding agents and IDEs.

</details>

<details>
<summary><strong>Is Phronia for solo developers or teams?</strong></summary>

Both. Solo developers use it for memory and repeatable workflow. Teams get the larger benefit: shared standards, task boundaries, reviewable context, and platform portability.

</details>

<details>
<summary><strong>Do I have to write every spec file manually?</strong></summary>

No. Many teams start by letting AI draft specs from existing code and then tighten the important parts by hand. Phronia works best when you keep the high-signal rules explicit and versioned.

</details>

<details>
<summary><strong>Why do my ZCode hooks not run after cloning a repository?</strong></summary>

`.zcode` is generated per checkout and gitignored. Run `phronia update` or
`phronia doctor --platform zcode`, trust the plugin in ZCode Settings, and start
a new session. See [ZCode 4.x](#zcode-4x).

</details>

<details>
<summary><strong>Can I temporarily compare a project with and without Phronia?</strong></summary>

Yes. `phronia ablate` temporarily removes all supported project-owned Phronia
surfaces after creating a verified recovery transaction outside the project.
Start a fresh agent session for the comparison, then run `phronia restore` to
recover the exact prior state. Use `--dry-run` to preview either operation.
The private recovery transaction includes exact `.phronia` task, spec, and
workspace bytes, which may contain user-authored sensitive text, and is kept
until restore verifies successfully.

This is different from `phronia uninstall` (permanent removal) and
`PHRONIA_HOOKS=0` (hooks only). Ablation does not launch agents, manage
worktrees, hide Git changes, or remove the global CLI, channel logs, or host
transcripts. If a managed path changes while ablated, restore refuses all
writes until the conflict is resolved.

</details>

## License & Provenance

Phronia is released under the [AGPL-3.0 license](./LICENSE).

Phronia is a fork of [Mindfold Trellis](https://github.com/mindfold-ai/Trellis).
Upstream attribution is preserved in [NOTICE.md](./NOTICE.md); the modification
log is in [docs/legal/modification-log.md](./docs/legal/modification-log.md).
