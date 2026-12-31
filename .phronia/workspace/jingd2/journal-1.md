# Journal - jingd2 (Part 1)

> AI development session journal
> Started: 2026-10-21

---



## Session 1: OpenCode v2 adapter support
<!-- phronia-session: v=2 fp=093d070db07bc258 -->

**Date**: 2026-10-28
**Task**: OpenCode v2 adapter support
**Package**: cli
**Branch**: `main`

### Summary

Added the opencode@v2 adapter (zero-dependency project-local shim), adapter selection with pin/probe/recorded/installed-shard precedence, base+shard templates, shard reconciliation on update, handshake adapterId, and host-scoped session identity. Released 2610.28.5 and verified on OpenCode 2.0.32 and an OMV project. Follow-up: real-host subagent dispatch.

### Git Commits

| Hash | Message |
|------|---------|
| `dfc66b16` | feat(opencode): add OpenCode v2 adapter support |
| `dbdfed75` | fix(opencode): infer the installed shard when no harness is available |
| `c381e689` | chore(release): 2610.28.5 |
| `3099ae27` | chore(omv): sync Phronia integration guidance and ignore machine-local ZCode files |
| `ae1e3704` | docs(spec): record adapter-generation convention |

### Status

[OK] **Completed**


## Session 2: Parallel tasks and coordinator mode
<!-- phronia-session: v=2 fp=92fad05f991727e3 -->

**Date**: 2026-10-28
**Task**: Parallel tasks and coordinator mode
**Package**: cli
**Branch**: `main`

### Summary

Implemented parallel task execution and coordinator mode: planner/footprint/dependency waves, shared runtime with claim/lease/lock, per-task worktrees and cleanup, serial local integrate with verify-on-rebased-result, remote PR/MR handoff, conflict classification/handoff, coordinator dispatch manifest with fail-closed capability gates, workflow/skills/docs, archive guard, and footprint/docs-lock commands. Full pnpm verify and a no-remote two-task dogfood passed; version 2610.28.6.

### Git Commits

| Hash | Message |
|------|---------|
| `24357519` | feat(parallel): add core planning, index, workspace, and integration policies |
| `39cf6465` | feat(parallel): add shared runtime, git/forge/lease adapters, and parallel config |
| `53ebdcfa` | feat(parallel): add CLI planning, workspace, lease, and worktree commands |
| `2cc9bc5a` | feat(parallel): add integrate, commit, remote handoff, and conflict recovery |
| `354384cc` | feat(parallel): add coordinator mode, capability gates, and dispatch manifest |
| `f5a0886b` | feat(parallel): add footprint command and serialized docs generation |
| `7ffbe930` | docs(parallel): wire workflow, skills, archive guard, and spec |
| `bf312b0e` | fix(parallel): resolve worktree task refs and expose integrate --session-key |
| `774a7845` | chore(omv): finalize parallel-task-execution feature |
| `f178d79d` | chore: sync generated shims for 2610.28.6 |
| `599d35fb` | test(parallel): raise coordinator dispatch timeout for git-heavy cases |

### Status

[OK] **Completed**


## Session 3: Parallel dispatch admission
<!-- phronia-session: v=2 fp=8e6bc20f8d1b19c7 -->

**Date**: 2026-10-29
**Task**: Parallel dispatch admission
**Package**: cli
**Branch**: `main`

### Summary

Added dispatch admission at the subagent boundary: pure policy, zero-cost runtime facts, deny/guard rendering across ZCode/Claude/OpenCode/Codex, parent-task container semantics, task.py parent gate, workspace main reuse, and session-key ticket bridge. Verified with pnpm verify, ZCode 3.16.3 live deny, real plugin bridge, and worktree e2e.

### Git Commits

| Hash | Message |
|------|---------|
| `433baad0` | feat(parallel): enforce dispatch admission at subagent spawn |

### Status

[OK] **Completed**


## Session 4: Spec post-integration sync and worktree ergonomics
<!-- phronia-session: v=2 fp=8e81ee952bde309e -->

**Date**: 2026-10-29
**Task**: Spec post-integration sync and worktree ergonomics
**Package**: cli
**Branch**: `main`

### Summary

Moved spec out of the execution plane: tasks emit spec-delta, code tasks cannot merge .phronia/spec, and a serialized spec plan/commit applies it after integrate. Fixed archive branch resolution from the registry/integration landing, clarified dispatch next for multi-session work, added parallel launch, declarative worktree inputs/ignored inputs/build hints, and doctor/status spec visibility. CI e2e covers the three-task spec-delta flow.

### Git Commits

| Hash | Message |
|------|---------|
| `71d7fe76` | feat(parallel): post-integration spec sync and worktree ergonomics |

### Status

[OK] **Completed**


## Session 5: Adopt managed-path kinds and migration tail
<!-- phronia-session: v=2 fp=bd89ee77ea059825 -->

**Date**: 2026-10-30
**Task**: Adopt managed-path kinds and migration tail
**Package**: cli
**Branch**: `main`

### Summary

Split managed roots into dirs and files so adopt never walks a file, replaced the legacy trellis-* rename with a plan/apply retirement that prunes empty trees, and made post-rename failures restore the legacy root. Released 2610.30.1 through CI.

### Main Changes

- Registry: extraManagedPaths split into extraManagedDirs and managedFiles; added getManagedDirs/getManagedFiles/getPlatformOwnedPaths
- Derived sets: ALL_MANAGED_PATHS for path gates and backups, ALL_MANAGED_DIRS for directory walkers
- adopt: plan/apply legacy retirement (prune empty, rename free targets, report collisions) with dry-run prediction
- adopt: roll back the workflow-root rename on failure and print the backup path

### Git Commits

| Hash | Message |
|------|---------|
| `a37e7004` | fix(cli): type managed roots as dirs or files in adopt |
| `82975c7e` | chore(release): 2610.30.1 |

### Testing

- [OK] pnpm verify: core 926 passed (1 skipped), cli 2138 passed, testing 23 passed
- [OK] adboost 0.5.19 read-only copy: adopt completed, 0 leftover trellis-* dirs, 2 conservative needs-review entries

### Status

[OK] **Completed**

### Next Steps

- Run phronia upgrade locally, then remove adboost/.phronia and re-run phronia adopt


## Session 6: Workspace provisioning: unified base resolver and git-derived registry
<!-- phronia-session: v=2 fp=0e3c5de488526c43 -->

**Date**: 2026-11-11
**Task**: Workspace provisioning: unified base resolver and git-derived registry
**Package**: cli
**Branch**: `main`

### Summary

Unified worktree base resolution in core, made git the source of truth for worktree inventory, fixed multi-provisional registry keying, and added taskless hotfix provisioning; released 2611.11.1.

### Git Commits

| Hash | Message |
|------|---------|
| `cffe1a86` | fix(workspace): unify base resolution and provision detached worktrees |
| `527ac898` | chore(task): plan workspace-provisioning |

### Status

[OK] **Completed**


## Session 7: dsh terminal dispatch with settlement ledger
<!-- phronia-session: v=2 fp=232a365cec21a36f -->

**Date**: 2026-12-03
**Task**: dsh terminal dispatch with settlement ledger
**Package**: cli
**Branch**: `main`

### Summary

Implemented Phronia-owned phronia_dispatch and phronia_wait backed by a global settlement ledger, replacing the native subagent fallback for dsh. Dispatch admission is evidence-aware, and child context plus role skill were verified on dsh 0.2.2-rc.5. Released core/cli/dsh 2612.3.1 and passed the published-package E2E suite.

### Main Changes

- Added phronia_dispatch: admission policy first, ctx.subagents.startActivation on allow, returns childId/name/state without text parsing.
- Added phronia_wait: ledger-first terminal settlement, fail-closed on unknown or cross-parent child IDs, live subagent/end fallback, 120s host timeout only as last resort.
- Recorded subagent/end settlements in a parent-scoped LRU ledger without prompt or task text.
- Fixed dsh plugin service receivers, pre-step decision message injection, and tool output.render; declared commands/shellEnv/subagents/tools/sessionProjections in inject.
- Updated workflows and docs to prefer dispatch/wait over native subagent, with docs-site migration guidance.

### Git Commits

| Hash | Message |
|------|---------|
| `94d5b589` | feat(dsh): add phronia_dispatch and settlement ledger |
| `dfaa2441` | chore(release): 2612.3.1 |

### Testing

- [OK] Released @phronia/core, @phronia/cli, @phronia/dsh 2612.3.1.
- [OK] Published-package dsh E2E passed: main context, planning deny, dispatch childId, child context and role skill, late wait completed via ledger, unknown child fail-closed.
- [OK] pnpm core/cli/dsh/testing test suites passed.

### Status

[OK] **Completed**

### Next Steps

- Optional: archive older 12-02 dsh parity tasks after explicit confirmation.


## Session 8: dsh plugin lifecycle, host facts, and project gating
<!-- phronia-session: v=2 fp=c95722cdb754b141 -->

**Date**: 2026-12-03
**Task**: dsh plugin lifecycle, host facts, and project gating
**Package**: cli
**Branch**: `main`

### Summary

Add profile auto-discovery and read-only update checks to phronia dsh; record real dsh harness versions and keep unknown-identity evidence; gate every dsh plugin surface per session so non-.phronia workspaces stay inert.

### Git Commits

| Hash | Message |
|------|---------|
| `21e9e5d3` | feat(dsh): profile-aware plugin lifecycle and per-session activation |

### Status

[OK] **Completed**


## Session 9: ZCode 4.x onboarding and hook UTF-8 hardening
<!-- phronia-session: v=2 fp=3f64d051942eae05 -->

**Date**: 2026-12-10
**Task**: ZCode 4.x onboarding and hook UTF-8 hardening
**Package**: cli
**Branch**: `main`

### Summary

Fix shared Python hook UTF-8 I/O for non-UTF-8 Windows locales; add ZCode plugin support classification and doctor trust guidance; replace upstream README with Phronia onboarding; release 2612.10.1.

### Git Commits

| Hash | Message |
|------|---------|
| `24c0af68` | fix(zcode): harden hook UTF-8 I/O and document 4.x trust |
| `8256d1c6` | chore(release): 2612.10.1 |

### Status

[OK] **Completed**


## Session 10: Generate .zcode/.gitignore for machine-local files
<!-- phronia-session: v=2 fp=a10b4d2161348baa -->

**Date**: 2026-12-10
**Task**: Generate .zcode/.gitignore for machine-local files
**Package**: cli
**Branch**: `main`

### Summary

Make phronia init/update/doctor write .zcode/.gitignore so config.json, hooks/, and plugins/ are never staged by a normal git add; add a real git-init staging regression test; release 2612.10.2.

### Git Commits

| Hash | Message |
|------|---------|
| `6b846e11` | fix(zcode): generate .zcode/.gitignore for machine-local files |
| `641c1a3b` | chore(release): 2612.10.2 |

### Status

[OK] **Completed**


## Session 11: DSH 0.4 plugin compatibility
<!-- phronia-session: v=2 fp=e96781edbaf6666d -->

**Date**: 2026-12-31
**Task**: DSH 0.4 plugin compatibility
**Package**: cli
**Branch**: `main`

### Summary

Added dsh@v3 for DSH 0.4.0-rc.2+, adapted commands, live cwd, compaction checks, and subagent lineage/relay handling; preserved v1/v2 and added contract fixtures.

### Git Commits

| Hash | Message |
|------|---------|
| `358517ee9f49cf9116d98163e34e7dc31776f5e9` | feat(dsh): support DeepSeek Harness 0.4 |

### Status

[OK] **Completed**
