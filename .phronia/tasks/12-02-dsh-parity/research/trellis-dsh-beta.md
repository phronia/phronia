# Trellis dsh beta implementation (reference, not a template)

Date: 2026-12-02
Source: tag `v0.7.0-beta.4`, commit `9f3604a4` ("feat(dsh): add native
subagent workflow on beta (#548)") plus follow-up doc commits `b3501bf7` and
`6b24e305`. The commit is not an ancestor of Phronia `main`; the code is
pre-rename (`trellis-*`), and the stable line (`0.6.15`) still runs dsh inline.

## What the beta adds

### Project assets

`packages/cli/src/configurators/dsh.ts` (beta) writes:

- `.agents/skills/` — shared workflow + bundled skills, neutral resolver
  (byte-identical to Codex/Gemini/Pi/Kimi).
- `.dsh/skills/trellis-{start,continue,finish-work}/SKILL.md` — entry skills.
- `.dsh/skills/trellis-agent-{research,implement,check}/SKILL.md` —
  child-only role skills. Names deliberately avoid colliding with the
  main-session `.agents/skills/trellis-check` etc.
- `.dsh/DSH.md` — operator guide; also gives the config dir a tracked file
  for detection and uninstall scoping.

Role skills carry `user-invocable: false`, a recursion guard (do not spawn
another role), and the pull-based prelude on implement/check. Research is
exempt from the prelude and must persist findings under the task's
`research/` directory.

### Dispatch protocol

`packages/cli/src/templates/trellis/workflow.md` adds DeepSeek Harness to the
class-2 lists and adds a capability-aware dispatch paragraph:

- Tell the child to load exactly one role skill.
- If the optional companion exposes `trellis_wait`, use dsh's default
  continuable background mode, do independent work, then call `trellis_wait`
  once per dependent child id.
- Without `trellis_wait`, dispatch every child with `run_in_background: false`
  from the outset.
- Never poll, sleep, use `job_output`, or leave a background child without an
  event-driven wait path.

### Session identity

`.trellis/scripts/common/active_task.py` changes:

1. `dsh` joins `_KNOWN_PLATFORMS`.
2. `DSH_SESSION_ID` is the first entry in `_ENV_SESSION_KEYS`, because a dsh
   session launched from Codex still carries `CODEX_THREAD_ID`; the untargeted
   lookup walks the table in order.
3. `resolve_context_key()` gains two precedences before the generic override:
   - `DSH_TRELLIS_CONTEXT_ID` (companion plugin, trusted per-execution value)
   - `DSH_SHELL=1` plus `DSH_SESSION_ID` (dsh rebuilds the complete `DSH_*`
     namespace for every managed shell, so the pair cannot be inherited)

### CLI adapter

`.trellis/scripts/common/cli_adapter.py` gains dsh:

- config dir `.dsh`
- agent path `.dsh/skills/trellis-agent-<role>/SKILL.md`
- commands path `.dsh/skills/trellis-<name>/SKILL.md`
- headless launch `dsh --profile headless <prompt>`
- resume `dsh --profile tui --resume <session-id>`
- platform detection includes `.dsh`

### Companion plugin contract

`dsh-trellis` is an optional profile plugin, not installed by `trellis init`.
The beta `DSH.md` capability table is explicit:

| Capability | Without plugin | With `dsh-trellis` |
| --- | --- | --- |
| Shared + entry skills | yes | yes |
| Session-scoped active task | yes via `DSH_SHELL=1` + `DSH_SESSION_ID` | managed per-execution identity |
| Roles | foreground native sub-agent | background native sub-agent |
| Per-turn breadcrumb | no | yes |
| Event-driven child wait | no | `trellis_wait` |
| Utility commands | no | `/trellis-status`, `/trellis-finish` |

## What to keep

- The separation between shared skills, entry skills, and child-only role
  skills is correct and collision-free. Keep the naming pattern, renamed to
  `phronia-*`.
- Native sub-agent dispatch with a foreground fallback is the correct
  no-plugin baseline.
- Nested-host identity precedence (`DSH_SHELL` + `DSH_SESSION_ID` before a
  generic inherited override) is a real bug fix, not a preference. Keep it.
- The "never poll; use a settlement event or do the work inline" rule is
  correct for dsh.

## What not to copy

- Trellis's flat configurator has no harness-version axis. dsh is a developer
  preview with breaking plugin API changes; Phronia must model adapter shards,
  engine ranges, and runtime evidence.
- Trellis stores the companion plugin outside its own repo and lets the
  plugin own the per-turn logic. Phronia should own the context logic in
  `@phronia/core/context` and keep the plugin thin.
- Trellis's beta is a separate branch with docs-only capability statements.
  Phronia should make capability availability machine-readable through a
  handshake so `doctor`, workflow rendering, and tests agree.
- The beta role-skill `trellis-*` names are not reusable as-is; Phronia uses
  `phronia-agent-*`.
