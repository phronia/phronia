# PRD: DeepSeek Harness parity with ZCode

## Status

Planning. Parent task. Children are created after design review.

## Background

Phronia currently treats DeepSeek Harness (dsh) as a registered but
low-capability platform: skills are installed, but workflow context is
pull-based, implement/check/research run inline, and there is no host bridge
for per-turn state, sub-agent context, dispatch admission, or shell identity.

Trellis's `v0.7.0-beta.4` proved that dsh can run native sub-agents with
child-only role skills and a foreground fallback. It also proved that
ZCode-level behavior needs an optional companion plugin for per-turn
breadcrumbs, session identity, event-driven waiting, and utility commands.

The user is moving from ZCode to dsh because ZCode disabled project-level
plugins. dsh is plugin-first and installs plugins per profile, which is a more
stable host surface. The expected outcome is that dsh is usable as the primary
harness without losing the workflow guarantees Phronia provides on ZCode.

## Goal

Bring dsh to ZCode-level workflow support through a layered, terminal-state
architecture:

1. Native sub-agent dispatch and child-only role skills available without any
   host plugin.
2. A profile-scoped `@phronia/dsh` Cordis plugin that supplies push context,
   dispatch admission, shell identity, event-driven waiting, and utility
   commands.
3. Runtime capability evidence so `doctor`, workflow rendering, and tests
   agree on what is actually available.
4. Harness-version shards so dsh's developer-preview breaking changes are
   isolated instead of leaking into core.
5. No shortcut that leaves a future migration, duplicate context logic, or an
   unverifiable "it probably works" path.

## Users and scenarios

- A developer initializes a new project with `phronia init --dsh` and expects
  the same task workflow, specs, and sub-agent responsibilities as ZCode.
- A developer installs `@phronia/dsh` into their dsh profile and expects
  automatic session context, per-turn workflow state, sub-agent context,
  dispatch gating, and shell identity.
- A developer without the plugin still gets a working, clearly degraded
  inline/foreground workflow, not a silent no-op.
- A maintainer upgrades dsh across a breaking release and expects `doctor` to
  say which adapter/plugin combination is supported, not to guess.
- A maintainer running CI without dsh expects deterministic output and no
  network or profile writes.

## Requirements

### R1. Project assets

- `phronia init --dsh` and `phronia update` write:
  - shared workflow/bundled skills under `.agents/skills/`;
  - entry skills under `.dsh/skills/phronia-{start,continue,finish-work}/`;
  - child-only role skills under
    `.dsh/skills/phronia-agent-{research,implement,check}/`;
  - `.dsh/DSH.md`.
- Role skills are not user-invocable, carry the pull-based prelude where
  applicable, and include a recursion guard.
- No hooks, settings, or `.dsh/agents` files are written; dsh has no such
  project-level surfaces.
- Shared `.agents/skills` files remain byte-identical to other neutral
  writers.

### R2. Native sub-agent baseline

- Without any plugin, the main session can dispatch implement/check/research
  through dsh's native `subagent` tool with the child loading exactly one
  role skill.
- The fallback is foreground dispatch; the workflow never polls or sleeps.
- The active task is passed in the dispatch prompt and is also resolvable
  from the session identity.

### R3. Session identity

- `DSH_SESSION_ID` is the canonical dsh identity and is verified against a
  live dsh release.
- A dsh session launched from another host must not inherit that host's
  Phronia context key. The managed-shell pair (`DSH_SHELL=1` +
  `DSH_SESSION_ID`) outranks a generic inherited override.
- The optional plugin may provide a trusted per-execution context id; it
  outranks the generic override but not the managed-shell identity when the
  two disagree, unless the plugin explicitly forwards a child identity.

### R4. Host plugin (parity path)

- A separately publishable `@phronia/dsh` package exists, installable with
  `dsh plugin --profile <name> add @phronia/dsh`.
- The plugin provides, when its dsh host supports the corresponding surface:
  - session-start and per-turn workflow-state injection;
  - sub-agent task context pushed at the child's first step;
  - dispatch admission (deny/ask) for policy violations;
  - shell identity for managed shells;
  - event-driven child settlement waiting;
  - utility commands for status/finish/doctor.
- The plugin is a thin bridge. It does not reimplement workflow, task, or spec
  logic; it calls the project's Phronia context entrypoint.
- The plugin writes a machine-readable handshake that records its version,
  context schema version, supported events, and resolved capabilities.
- The plugin degrades cleanly when a dsh profile lacks an optional service.

### R5. Runtime capability evidence

- The static capability matrix remains the fail-closed baseline.
- A plugin handshake may upgrade behavior and feature availability only for
  the capabilities it declares and the harness supports.
- `phronia doctor --platform dsh` reports plugin presence/absence, adapter,
  harness version, handshake age, and per-feature availability with a reason.
- Workflow rendering can choose the dsh dispatch mode deterministically from
  evidence plus config, not from the model guessing.

### R6. Harness-version shards

- dsh is modeled with adapter shards and semver ranges; unknown or
  unverified versions are `unsupported`, not silently mapped to the latest
  shard.
- `dsh --version` is probed.
- The plugin declares an `engines.dsh` range that matches the adapter matrix.
- A handshake that names a different adapter/version than the selected one is
  reported as `schema-drift`.

### R7. Installation, upgrade, and uninstall lifecycle

- `phronia init --dsh` never writes the user's dsh profile.
- `phronia dsh install --profile <name>` performs an explicit, idempotent
  install; `status`, `update`, and `uninstall` cover the lifecycle.
- `doctor` explains the next command when the plugin is missing or stale.
- Project uninstall removes only project assets, never a profile plugin.

### R8. Documentation and migration

- The platform map, generated capability matrix, spec platform tables, and
  user-facing multi-platform docs describe dsh's two modes (with/without
  plugin).
- A ZCode-to-dsh migration guide covers keeping both configured during
  transition, installing the plugin per profile, verifying with doctor, and
  removing ZCode when ready.
- An ADR records why parity is plugin-based, why install is profile-scoped,
  and why the plugin is thin.

### R9. Non-functional constraints

- No context logic duplication between core, Python shims, and the plugin.
- No hard-coded platform lists where the registry or capability matrix can
  derive them.
- No silent no-op: every unavailable feature has a reason and a next step.
- No project init writing outside the project.
- No shell interpolation; no task/prompt content in logs or handshakes.
- No new dependency in `@phronia/core` or `@phronia/cli` on dsh packages.
- Every published package is version-locked and covered by release preflight.
- Performance: the plugin must not add a process spawn on every model step
  when state is unchanged; it must dedupe by digest and cache per turn.
- Compatibility: no regression for the other 21 platforms.

## Non-goals

- Coordinator mode / parallel per-task worktrees on dsh in the first delivery.
- Rewriting dsh sub-agent arguments (dsh forbids it); context is attached, not
  mutated.
- Installing a project-local plugin or writing the user profile from `init`.
- Supporting unverified dsh versions or silently reusing a shard.
- Replacing ZCode automatically or deleting an existing ZCode setup.
- A web settings panel for the plugin in the first delivery (optional later).

## Acceptance criteria

- [ ] AC1: A fresh `phronia init --dsh` produces the project asset layout in
      R1, and tests assert no hooks/settings/agents files.
- [ ] AC2: Without the plugin, `doctor --platform dsh` reports the native
      sub-agent baseline and every unavailable push feature with a reason.
- [ ] AC3: With the plugin installed and a handshake present, doctor reports
      session start, workflow state, sub-agent context, dispatch admission,
      and shell identity as available, and the workflow selects the
      background + wait path when the host supports it.
- [ ] AC4: A policy-denied dispatch is actually blocked (or escalated to
      approval) with a model-visible reason; a context build failure never
      silently pretends success.
- [ ] AC5: `dsh@v1` and `dsh@v2` shards select correctly; an unknown version
      is `unsupported`; a handshake mismatch is `schema-drift`.
- [ ] AC6: `@phronia/dsh` is published and version-locked with core/cli;
      `phronia dsh install/status/update/uninstall` are idempotent.
- [ ] AC7: `init` never writes a profile; only an explicit `phronia dsh
      install` does.
- [ ] AC8: Core/CLI/plugin/spec/docs tests pass; the other 21 platforms show
      no capability or workflow regression.
- [ ] AC9: The design's invariants (single source of context, no silent
      no-op, no duplicate logic, capability evidence) are enforced by tests,
      not just documented.
- [ ] AC10: The ZCode-to-dsh migration guide is executable end to end on a
      clean project.

## Success metrics

- dsh reaches ZCode parity on session start, per-turn state, sub-agent
  context, dispatch admission, shell identity, role definitions, and utility
  commands.
- Coordinator remains explicitly gated rather than falsely advertised.
- `doctor` can explain every dsh feature state without reading source.
- No new platform-specific branch in `@phronia/core/context`.

## Risks

- dsh developer-preview API churn. Mitigation: adapter shards, engine ranges,
  handshake, contract fixtures, fail-closed unknown.
- Profile installation friction across web/headless/tui/desktop. Mitigation:
  explicit per-profile commands, status output, doctor guidance.
- Plugin process-spawn latency. Mitigation: digest dedupe, per-turn cache,
  optional in-process fast path later.
- dsh cannot rewrite sub-agent prompts. Mitigation: push task context at the
  child's first `agent/pre-step`; pre-tool is admission-only; keep the role
  skill prelude as the no-plugin fallback.
- Version skew between a global plugin and a project's Phronia CLI.
  Mitigation: the plugin calls the project CLI and validates the context
  schema version.

## Open questions

Resolved by `design.md`:

- Plugin package boundary and release plumbing.
- Exact context bridge protocol and failure policy.
- Runtime capability overlay shape.
- Workflow dispatch-mode rendering.
- Test and migration strategy.
