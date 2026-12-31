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
| Sub-agent dispatch | Native foreground sub-agent; main session implements/checks inline only when dispatch is unavailable | `phronia_dispatch` starts the role child through the public host subagent API and returns a stable `childId`/`name`; foreground native `subagent` is the guarded fallback when the tool is unavailable |
| Session-scoped active task | `DSH_SHELL=1` + `DSH_SESSION_ID` | Managed per-execution `DSH_PHRONIA_CONTEXT_ID` |
| Context hooks | None — pull-based: skills read `.phronia/` files directly | Session-start + per-turn breadcrumb injection; the child's first `agent/pre-step` pushes sub-agent task context |
| Event-driven child wait | None — dispatch foreground | `phronia_wait` is ledger-first: a child that settled before the call returns its recorded terminal state; a running child settles on live `subagent/end`. No polling |
| Utility commands | None — entry points are skills | `/phronia-status`, `/phronia-finish`, `/phronia-doctor` |
| Dispatch admission | `inject` only (context, never block) | `tools/pre-execute` returns `allow` / `deny` / `ask` for admission; evidence records `block` only after the admission proof test |
| Runtime evidence | None | `.phronia/.runtime/harness/dsh.plugin.json` |

## Host plugin (optional, per profile)

The project assets above are the no-plugin baseline. Automatic session and
per-turn context require the profile-scoped `@phronia/dsh` plugin:

```bash
phronia dsh install --all                   # every profile under $DSH_HOME/profiles
phronia dsh update                          # every profile that already has the plugin
phronia dsh check                           # installed vs. published latest, no writes
phronia dsh status                          # evidence, adapter, features
```

`phronia init --dsh` only prints the install command. Install into a profile
only when you explicitly run `phronia dsh install` (or pass
`--with-dsh-plugin --dsh-profile <name>` to `init`). Without flags, `install`
and `update` target every profile whose manifest already declares
`@phronia/dsh`; pass `--profile <name>` (repeatable) to narrow the set or
`--all` to include profiles that do not have it yet. The `desktop` profile
belongs to the DeepSeek Harness application: bulk commands skip it, and its
plugin is managed from **Plugins** in the app. Installs are idempotent;
`update` asks pnpm for `--latest` so a CalVer bump is not blocked by the
manifest's caret range. Restart dsh after installing. `phronia doctor
--platform dsh` reports plugin presence, evidence age, schema drift, and
per-feature availability.

The plugin is loaded per profile, not per workspace, so a session in a
directory without `.phronia` stays inert: no Phronia context, no
`DSH_PHRONIA_CONTEXT_ID` in shell calls, no evidence file, and the Phronia
tools answer with a "no .phronia project root" reason. The tool schemas
themselves remain profile-level registrations (dsh has no per-session tool
visibility), but they do nothing outside a project.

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
3. Implement/check/research use `phronia_dispatch` with `role`, `task_ref`,
   and `prompt`. The tool runs the project dispatch policy first (a denial
   starts no child), starts the child through the public host subagent API,
   and returns `{ childId, name, state: "started" }`. The child prompt starts
   with `Active task: <path>` and names exactly one role skill
   (`phronia-agent-<role>`).
4. When dependent work is done, call `phronia_wait` once with the returned
   `subagent_id`. The plugin-global settlement ledger records every
   `subagent/end`, so a wait made after the child settled returns the real
   terminal state instead of timing out. Never poll, sleep, `job_output`, or
   leave a child without a wait path.
5. If the injected `Phronia dsh host:` line reports `phronia_dispatch=no`,
   fall back to the native `subagent` tool with `Active task: <path>` first
   and the `phronia-agent-<role>` role skill. `tools/pre-execute` is
   admission-only (`allow` / `deny` / `ask`, never argument rewriting) and the
   child's first `agent/pre-step` pushes the context. The native result is
   only a display name, so do not guess a child id for `phronia_wait`.
6. `phronia_wait` returns the resolved child id plus
   `completed | failed | aborted | refused | max-tokens | unknown`, the report
   path when available, and `source: ledger|host|live|unknown`. Any
   non-success state is returned, not treated as success. Unknown or
   cross-parent children fail closed with a reason.
7. `/phronia-status` and `/phronia-finish` are read-only summaries;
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
  `Phronia dsh host: phronia_dispatch=yes|no; phronia_wait=yes|no; subagent_background=supported|foreground-only|unknown`.
  The workflow reads those concrete flags instead of guessing about the host
  profile. `phronia_dispatch=yes` means the public activation API is
  registered; `no` means the workflow uses the guarded native `subagent`
  fallback. `subagent_background` follows the harness version; unknown
  versions render `unknown` and the workflow dispatches foreground.
- `phronia_dispatch` and `phronia_wait` are registered with the official dsh
  `ToolDefinition` shape: `{ name, description, parameters, output: { schema,
  render }, execute(args, exec), isConcurrencySafe, timeoutMs? }`.
  `phronia_dispatch` calls `ctx.subagents.startActivation` and returns the
  host-proven `childId`; `phronia_wait` checks the settlement ledger before
  subscribing to live `subagent/end`. `tools/pre-execute` remains
  admission-only for the native fallback; the child's first `agent/pre-step`
  performs the context push.
- `@phronia/dsh` supports DeepSeek Harness 0.1.x, 0.2.x, and 0.4.0-rc.2 or
  newer 0.4.x below 0.5.0. On 0.4 it reads live directories from the `workingDirectory`
  service and returns structured command results; 0.3.x remains unsupported.
- `phronia doctor --platform dsh --fix` repairs project dsh template drift
  (missing or pristine files) and keeps user-modified files. It never writes a
  dsh profile.
- The shipped `minimal` agent preset composes only `bash` +
  `str_replace_editor`; the default presets include `web_search` and the
  filesystem/terminal tools the skills assume.
