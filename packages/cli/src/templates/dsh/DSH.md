# Phronia on DeepSeek Harness (dsh)

dsh is a **class-2 pull-based + native sub-agent** Phronia host: no
session-start hook auto-injects workflow context, so the agent loads the
Phronia skills on demand through its skill-loader tool.

## Capability modes

| Capability | Project assets only | With `@phronia/dsh` plugin |
| --- | --- | --- |
| Skills (`.agents/skills/phronia-*/SKILL.md`) | Yes — dsh discovers this shared root natively | Yes |
| Entry skills (`.dsh/skills/phronia-*/SKILL.md`) | Yes — dsh's own project skill root (highest rank) | Yes |
| Role skills (`.dsh/skills/phronia-agent-*/SKILL.md`) | Yes — child-only (`user-invocable: false`) | Yes |
| Sub-agent dispatch | Native foreground sub-agent; main session implements/checks inline only when dispatch is unavailable | Native sub-agent; background + `phronia_wait` when the host reports `phronia_wait=yes; subagent_background=supported`, otherwise foreground |
| Session-scoped active task | `DSH_SHELL=1` + `DSH_SESSION_ID` | Managed per-execution `DSH_PHRONIA_CONTEXT_ID` |
| Context hooks | None — pull-based: skills read `.phronia/` files directly | Session-start + per-turn breadcrumb injection; the child's first `agent/pre-step` pushes sub-agent task context |
| Event-driven child wait | None — dispatch foreground | `phronia_wait` over `subagent/end` (no polling) |
| Utility commands | None — entry points are skills | `/phronia-status`, `/phronia-finish`, `/phronia-doctor` |
| Dispatch admission | `inject` only (context, never block) | `tools/pre-execute` returns `allow` / `deny` / `ask` for admission; evidence records `block` only after the admission proof test |
| Runtime evidence | None | `.phronia/.runtime/harness/dsh.plugin.json` |

## Host plugin (optional, per profile)

The project assets above are the no-plugin baseline. Automatic session and
per-turn context require the profile-scoped `@phronia/dsh` plugin:

```bash
phronia dsh install --profile web            # or: --profile headless
phronia dsh status                          # evidence, adapter, features
```

`phronia init --dsh` only prints this command. Install into a profile only
when you explicitly run `phronia dsh install` (or pass
`--with-dsh-plugin --dsh-profile <name>` to `init`). Installs are idempotent;
restart dsh after installing. `phronia doctor --platform dsh` reports plugin
presence, evidence age, schema drift, and per-feature availability.

## Quick start

```bash
phronia init --dsh -u your-name
dsh web        # or: dsh --profile headless "start a Phronia task for ..."
```

In dsh:

1. Open a session in the project root and describe the work in natural
   language. For a new task the agent should load the `phronia-start` skill,
   which reads the current task state from `.phronia/` and routes to
   `phronia-brainstorm` (unclear requirements), `phronia-before-dev` (about to
   write code), `phronia-check` (done coding), or `phronia-update-spec`
   (learned something worth capturing).
2. Entry skills are `phronia-start` / `phronia-continue` / `phronia-finish-work`
   in `.dsh/skills/`. You can also ask for them by name at any time.
3. Implement/check/research run as native sub-agents: the main session
   dispatches `phronia-agent-implement`, `phronia-agent-check`, or
   `phronia-agent-research` with `Active task: <path>` on the first prompt
   line. The child loads exactly that one role skill. `tools/pre-execute` is
   admission-only: it returns `allow`, `deny`, or `ask` based on dispatch
   policy and never rewrites arguments. The child's own first `agent/pre-step`
   pushes the task context as a `<system-reminder>` message (reusing the plan
   the dispatch hook evaluated, so the bridge is not called twice). If native
   dispatch is unavailable, the main session does the work inline.
4. Read the injected `Phronia dsh host:` line: when
   `phronia_wait=yes; subagent_background=supported`, dispatch in the
   background and call `phronia_wait` once per dependent child; otherwise
   dispatch foreground. Never poll, sleep, or leave a background child without
   a wait path.
5. `phronia_wait` returns the resolved child id plus
   `completed | failed | aborted | refused | max-tokens | unknown` and the
   report path when available. It resolves names through the host subagent
   catalog when present; without the catalog, pass the session id. Any
   non-success state is returned, not treated as success.
6. `/phronia-status` and `/phronia-finish` are read-only summaries;
   `/phronia-doctor` reports plugin evidence and `--fix` repairs project dsh
   template drift only (never the profile). Commands set `recordInput: false`
   and do not add model messages. `phronia:finish-work` is still a skill — say
   "finish the phronia task" (or load the skill) rather than expecting a slash
   palette.

## File map

- `.agents/skills/` — auto-triggered workflow skills (`phronia-before-dev`,
  `phronia-brainstorm`, `phronia-check`, `phronia-break-loop`,
  `phronia-update-spec`) plus the bundled `phronia-meta` /
  `phronia-spec-bootstrap` / `phronia-session-insight` skills. Byte-identical
  to Codex / Gemini CLI / Pi / Kimi writes into the same shared root.
- `.dsh/skills/` — dsh-private entry skills (`phronia-start` /
  `phronia-continue` / `phronia-finish-work`) and child-only role skills
  (`phronia-agent-implement` / `phronia-agent-check` /
  `phronia-agent-research`).
- `.dsh/DSH.md` — this guide. It also gives dsh a tracked file in its config
  dir for detection and uninstall scoping.
- `.phronia/` — specs, tasks, workspace memory, and the shared scripts the
  skills invoke (`get_context.py`, `task.py`, ...).
- `.phronia/.runtime/harness/dsh.plugin.json` — machine-local evidence written
  by `@phronia/dsh`: plugin version, API/context schema, supported events,
  capabilities, and timestamp (no prompt or task text). It is what
  `phronia doctor` and `phronia dsh status` read.

## Notes

- Dispatch mode override: set
  `platforms.dsh.dispatch_mode: auto|sub-agent|inline` in
  `.phronia/config.yaml`. `auto` (default) and `sub-agent` use native
  sub-agent dispatch; `inline` keeps implement/check/research in the main
  session. Invalid values fall back to `auto`.
- Skill scripts pass `--platform dsh` to `get_context.py`; the value is used
  as a platform-scoped context key.
- `DSH_SESSION_ID` is the canonical dsh identity. A dsh shell launched from
  another host resolves `dsh_*` because dsh exports `DSH_SHELL=1` plus a
  complete `DSH_*` namespace into every managed shell.
- dsh writes no project-level hooks, settings, or declarative agent files.
  Roles are skills under `.dsh/skills/`, dispatched as native sub-agents; no
  `--agent` CLI id is used. Automatic context and shell identity come from the
  profile-scoped `@phronia/dsh` plugin, not from project files.
- The plugin adds one line to its injected session context:
  `Phronia dsh host: phronia_wait=yes|no; subagent_background=supported|foreground-only|unknown`.
  The workflow reads that concrete flag instead of guessing about the host
  profile. `subagent_background` follows the harness version; unknown versions
  render `unknown` and the workflow dispatches foreground.
- `phronia_wait` is registered with the official dsh `ToolDefinition` shape:
  `{ name, description, parameters, output: { schema }, execute(args, exec), isConcurrencySafe }`.
  `tools/pre-execute` is admission-only; the child's first `agent/pre-step`
  performs the context push.
- `phronia doctor --platform dsh --fix` repairs project dsh template drift
  (missing or pristine files) and keeps user-modified files. It never writes a
  dsh profile.
- The shipped `minimal` agent preset composes only `bash` +
  `str_replace_editor`; the default presets include `web_search` and the
  filesystem/terminal tools the skills assume.
