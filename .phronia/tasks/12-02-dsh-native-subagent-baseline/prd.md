# PRD: dsh native subagent baseline

## Goal

Phase 0 of `12-02-dsh-parity`. Make dsh a real native sub-agent platform
without any host plugin, so the workflow no longer runs implement/check inline
and the remaining gap is only the push/plugin layer.

## Dependencies

None. This is the first independently verifiable deliverable.

## Scope

- Project assets: child-only role skills and `.dsh/DSH.md`.
- Nested-host session identity precedence.
- Python CLI adapter support for dsh.
- Workflow routing from inline to sub-agent (foreground fallback).
- Adapter shards, `dsh --version` probe, sub-agent capability dimensions.
- Doctor baseline and docs/spec updates.

## Requirements

- `phronia init --dsh` writes `.dsh/skills/phronia-agent-{research,implement,check}/SKILL.md`
  with `user-invocable: false`, the pull-based prelude on implement/check, and
  a recursion guard.
- No `.dsh/hooks`, `.dsh/settings.json`, `.dsh/config.toml`, or `.dsh/agents`
  output. Shared `.agents/skills` stays byte-identical to other neutral
  writers.
- `DSH_SESSION_ID` remains the canonical dsh identity. A dsh shell launched
  from another host resolves `dsh_*`, not the outer host's key.
- `DSH_SHELL=1` + `DSH_SESSION_ID` resolves before `PHRONIA_CONTEXT_ID` for
  dsh shells. `DSH_PHRONIA_CONTEXT_ID` is reserved as the plugin-managed
  highest precedence value.
- Python CLI adapter supports `.dsh`, role skill paths, entry skill paths,
  `dsh --profile headless <prompt>`, and resume.
- Workflow routes dsh through `dsh-sub-agent` by default, with a config
  override `platforms.dsh.dispatch_mode: auto|sub-agent|inline`.
- The sub-agent block tells the main session to dispatch
  `phronia-agent-<role>`, the child to load exactly one role skill, and the
  fallback to foreground; no polling or sleep.
- `PROBE_COMMANDS.dsh` exists. `dsh@v1` and `dsh@v2` shards are defined with
  explicit ranges; unknown versions are `unsupported`.
- dsh sub-agent dimensions are `parallel` / `inherited` / `isolated`;
  `hookPolicy` stays `inject`.

## Acceptance criteria

- [ ] `phronia init --dsh` produces the role skills and no host files.
- [ ] Configurator tests assert role skill names, frontmatter, prelude, and
      absence of hooks/settings/agents.
- [ ] Session identity tests cover dsh launched from Codex and nested shells.
- [ ] Workflow rendering selects `dsh-sub-agent`; the inline block is no
      longer used by default.
- [ ] `doctor --platform dsh` shows the native sub-agent baseline and explicit
      reasons for unavailable push features.
- [ ] `pnpm --filter @phronia/cli test`, `pnpm --filter @phronia/core test --
      platform`, and `pnpm typecheck` pass.
- [ ] No behavior change for the other 21 platforms.

## Out of scope

- The `@phronia/dsh` plugin.
- Push context, dispatch admission, wait tool, host commands.
- Coordinator mode / per-task worktrees.
- Release lockstep for the new package (Phase 3).

## Reference

Parent design: `../12-02-dsh-parity/design.md` sections 3-5, 6.1-6.3, 7-8,
15-17. Parent execution plan: `../12-02-dsh-parity/implement.md` Phase 0.
