# Phase 0 review: dsh native subagent baseline

Date: 2026-12-02
Reviewer: coordinator session (parent `12-02-dsh-parity`)
Worktree: `.phronia-workspace/dsh-native-subagent-baseline`
Branch: `phronia/dsh-native-subagent-baseline`

## Status

Phase 0 implementation is complete and validated. Nothing is committed or
pushed. The branch is ready for commit/integration review.

## First pass

The implement sub-agent produced the Phase 0 deliverable:

- role skills `phronia-agent-{implement,check,research}` with
  `user-invocable: false`, recursion guard, and the pull-based prelude on
  implement/check;
- nested-host identity precedence (`DSH_PHRONIA_CONTEXT_ID` ->
  `DSH_SHELL=1` + `DSH_SESSION_ID` -> `PHRONIA_CONTEXT_ID`);
- Python CLI adapter support for dsh (paths, headless, resume, detection);
- workflow routing from inline to `dsh-sub-agent`, with `dsh-inline` override
  and foreground-only Phase 0 instructions;
- `dsh@v1` / `dsh@v2` adapter shards and `dsh --version` probe;
- doctor baseline, `docs/platform-matrix.md`, platform map, and
  platform-integration updates.

## Review findings and fixes

1. **Matrix renderer ignored adapter overrides.** `platform-matrix.ts` rendered
   only `CAPABILITIES[id]`, so regenerating the matrix reverted documented
   OpenCode v2 and ZCode details. Fixed by rendering
   `capabilitiesFor(id, adapter.id)` per adapter, joining differing mechanisms
   as `mechanism (v1) / tail (v2)`, and selecting the newest evidence. Added a
   renderer test.
2. **ZCode base capability was stale.** `CAPABILITIES.zcode.sessionStart` said
   `config("project-hooks | bridge | prelude")` while the configurator uses a
   project-local plugin. Fixed to `plugin("via plugins.dirs")` with ADR-0015
   evidence retained.
3. **dsh Python agent path double-prefixed.** `get_agent_path()` composed
   `phronia-agent-{name}` without stripping an existing prefix. Fixed by
   stripping `phronia-` then `agent-`, so `implement`, `phronia-implement`,
   and `phronia-agent-implement` all resolve to the same path. Mirrored the
   change in `.phronia/scripts/common/cli_adapter.py` and added assertions.

## Accepted decisions

- `dsh@v1` is the degraded fallback only when the probe is unavailable,
  matching the OpenCode pattern. A detected version outside the shard ranges
  is `unsupported`; a plugin evidence mismatch becomes `schema-drift`.
- `doctor` now includes `coordinator.mode` for every platform. This is
  additive and makes dsh's "parallel but workspace inherited" state visible.
- The marketplace mirror is a Trellis-branded submodule. Its workflow change
  is left in the submodule working tree. It needs a separate commit and push
  in that repository before the pointer can be bumped; it is not part of the
  main-repo commit.

## Validation

All reported by the implement sub-agent and re-run for the final polish:

- core + CLI rebuild: pass
- `docs/platform-matrix.md` regenerated from the rebuilt CLI: pass
- `platforms --check`: pass (22 platforms)
- `pnpm typecheck`: pass
- `pnpm lint`: pass
- `pnpm --filter @phronia/cli test -- platform-matrix`: pass (full suite,
  2180 tests)
- `pnpm --filter @phronia/core test -- platform`: pass (974 passed, 1 skipped)
- `python3 -m py_compile` on changed scripts and dogfood twin compare: pass

## Final matrix rows

```text
| `opencode` | opencode@v1 (>=1.0.0 <2.0.0), opencode@v2 (>=2.0.0 <3.0.0) | plugin experimental.chat.messages.transform (v1) / session.hook context (v2) | plugin tool.execute.before (v1) / tool.hook execute.before (v2) | plugin experimental.chat.messages.transform (v1) / session.hook context (v2) | tool-prefix TRELLIS_CONTEXT_ID command prefix (v1) / env OPENCODE_SESSION_ID (v2) | native .opencode/agents | hooks |
| `dsh` | dsh@v1 (>=0.1.0-rc.6 <0.2.0), dsh@v2 (>=0.2.0-rc.1 <0.3.0) | — | — | — | — | native skills | full |
| `zcode` | zcode@v1 | plugin via plugins.dirs | hook PreToolUse:Agent\|Task | hook UserPromptSubmit | hook ticket | native .zcode/agents | hooks |
```

## Open items

- Phase 0 committed on `phronia/dsh-native-subagent-baseline` as `6b7d5735`.
  Not pushed.
- The marketplace submodule now points at
  `https://github.com/phronia/marketplace.git`. The previous pinned commit
  `7d5298d` was a detached side-branch commit that is not on the fork; the
  pointer is now the fork's `main` `62a77c9`, which already contains the
  upstream DSH workflow sync (`cfb2f38`, `a478b28`, `62a77c9`). The old saved
  patch was obsolete and was removed. `.gitmodules` and the submodule pointer
  are uncommitted and belong in the final integration commit.
- `@phronia/dsh` is a package in this monorepo (`packages/dsh-plugin`), not a
  new Git repository.
- Phase 1 (`dsh-host-plugin-foundation`) starts from the Phase 0 branch.
