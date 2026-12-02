# ADR-0016: DeepSeek Harness host plugin and runtime evidence

- Status: accepted
- Date: 2026-12-02
- Deciders: Phronia maintainers
- Supersedes: none

## Context

DeepSeek Harness (dsh) is a Cordis-based host whose capability surface is
assembled from per-profile plugin bundles. It has no project-level hook or
plugin installation command: a project directory can carry skills and data,
but only a profile-scoped plugin can observe `agent/pre-step` or contribute
managed shell environment.

Phase 0 (`12-02-dsh-native-subagent-baseline`) shipped project assets only:
shared and dsh-private skills, native sub-agent role skills, dispatch routing,
and the dsh adapter shards. That baseline is pull-based. It cannot provide an
automatic session-start context, a per-turn workflow breadcrumb, or a shell
session identity, so `phronia doctor --platform dsh` correctly reports
`context.sessionStart`, `context.workflowState`, and shell identity as
unavailable.

The static capability matrix is deliberately fail-closed
(`packages/core/src/platform/capabilities.ts`). Upgrading dsh capability from
"the plugin package exists somewhere" would let a stale or mismatched plugin
look healthy. The existing adapter handshake
(`packages/core/src/platform/manifest.ts`) records payload key names, not the
plugin's supported event set, so it is not sufficient evidence.

## Options

1. **Project-local `--patch` plugin as the primary path.** Rejected: dsh
   documents that a patch does not change the profile's module-resolution
   root, and launch friction is high.
2. **Import `@phronia/core` into the plugin and run in-process.** Rejected:
   a profile plugin can be installed independently of the project's pinned
   core version, so workflow logic could run at the wrong version.
3. **Rely on `AGENTS.md` / skills only.** Rejected: no per-turn state, no
   automatic session context, no shell identity.
4. **Auto-install the profile plugin from `phronia init`.** Rejected: writes
   outside the project without explicit consent.
5. **Profile-scoped plugin plus versioned runtime evidence.** Chosen.

## Decision

Add the publishable package `@phronia/dsh` (`packages/dsh-plugin`) and a core
runtime-evidence overlay.

- The plugin is an ESM Cordis bundle with zero runtime dependencies. It uses
  local structural types for the Cordis context and declares no
  `@deepseek-ai/*` peers, so installing the package never pulls the host
  runtime or an unpublished transitive package.
- The plugin is a transport bridge. It resolves the nearest `.phronia` root,
  invokes the project's `phronia context --json` with `execFile`, a scrubbed
  environment, and a bounded timeout, and renders the returned blocks. It does
  not import `@phronia/core` at runtime and does not reimplement workflow,
  task, or spec rules.
- `agent/pre-step` maps step 1 to `session-start` and later steps to
  `user-prompt`. Blocks are rendered as `<system-reminder source="phronia">`
  messages with a digest; unchanged state is skipped. `sessionProjections`
  is used, when present, to detect that a prior breadcrumb was compacted away
  and re-inject.
- `shellEnv.register` emits a sanitized `DSH_PHRONIA_CONTEXT_ID` from the
  native session id. Core already resolves that value before
  `PHRONIA_CONTEXT_ID`.
- On the first successful context call the plugin writes
  `.phronia/.runtime/harness/dsh.plugin.json` inside an existing `.phronia`
  root. The record contains ids, versions, event names, capabilities, and a
  timestamp only. Writes are temp-in-same-dir + rename.
- Core gains `RuntimeHostEvidence`, `readHostEvidence`, and
  `resolveCapabilities`. The overlay upgrades a behaviour only when evidence
  names the event that proves it, matches the selected adapter, and uses the
  current context schema. The static matrix is never mutated.
  `featureStatus` accepts evidence and names the missing plugin event and the
  explicit install command. `doctor` reports plugin presence, evidence age,
  staleness, schema drift, and per-feature availability.
- `phronia dsh install --profile <name>` is the only install path.
  `phronia init --dsh` prints the command; `--with-dsh-plugin` opts into
  running it. `init` never writes a profile by default.
- Phase 2 extends the same plugin and evidence record:
  - `tools/pre-execute` parses the role and `Active task:` from the dispatch
    payload, evaluates the `subagent-spawn` plan, and returns the official
    dsh pre-tool decision `{kind:"allow"}` / `{kind:"deny", reason}` /
    `{kind:"ask", reason}` (or `next()` for non-dispatch/failure). dsh
    pre-tool decisions cannot attach context or rewrite arguments.
  - The child's own first `agent/pre-step` is the primary context path. It
    injects the plan as one `<system-reminder>` message, reusing the plan
    cached by the dispatch evaluation keyed by role + task (or evaluating it
    when the dispatch hook did not run). Dedupe uses role + task and the
    `<!-- phronia-dsh:<digest> -->` marker. The role-skill pull prelude remains
    the no-plugin fallback.
  - Evidence records `dispatchAdmission: "block"` only because a fake-host
    admission proof test shows a denied waterfall does not create a child;
    `ask` is recorded when configured. The plugin never claims prompt
    rewriting.
  - `phronia_wait` is registered with the official `ToolDefinition` shape
    (`parameters`, `output.schema`, `execute`), subscribes to the direct
    child's `subagent/end` (`SubagentRunEndInfo`), resolves a session id
    directly or a name through the host catalog, ignores other parents, and
    returns `completed | failed | aborted | refused | max-tokens | unknown`
    with the reason and report path. It never polls, sleeps, or calls
    `job_output`.
  - `/phronia-status`, `/phronia-finish`, and `/phronia-doctor` set
    `recordInput: false`, reject unexpected arguments/attachments, and are
    read-only except `doctor --fix`'s project dsh template repair (never a
    profile write).
  - `compat.ts` maps the harness version to
    `subagentBackground: supported | foreground-only | unknown`; the plugin
    appends a concrete `Phronia dsh host:` capability line to session context.
    Unknown versions fail closed to foreground dispatch.
- Optional services remain optional: a profile without `tools`, `commands`, or
  `subagents` still loads and records the matching capability as false.
  `phronia_wait` registers whenever `tools.register` and the event bus exist;
  `subagents` is only needed for name resolution, and without it a name is
  rejected with a reason while a session id still works.
- Phase 3 hardens and releases the same design:
  - Both `dsh@v1` and `dsh@v2` replay `session-start`, `user-prompt`,
    `subagent-spawn`, and `pre-shell` fixtures under
    `packages/testing/fixtures/contract/`. A version outside the shard ranges
    is `unsupported`; an evidence adapter mismatch is `schema-drift`.
  - `packages/dsh-plugin/package.json` `engines.dsh` is asserted equal to the
    union of the core adapter ranges.
  - The background mapping is the data table `DSH_BACKGROUND_MATRIX`; an
    unlisted version is `unknown`.
  - `DSH_E2E=1 pnpm --filter @phronia/dsh test:e2e` is a gated, honest
    real-host harness: temp `DSH_HOME`/profile, local `file:` install, scripted
    headless session, and assertions over host evidence/transcripts. It skips
    with a printed reason when `dsh` is absent and fails when
    `DSH_E2E_REQUIRED=1`.
  - `@phronia/dsh` is a third lockstep published package: release preflight,
    bump, publish plan, and publish workflow all cover core, cli, and dsh.
  - The ZCode → dsh migration keeps both projects, installs per profile,
    verifies with `phronia doctor --platform dsh`, removes `.zcode` only when
    ready, and rolls back by uninstalling the profile plugin.

## Consequences

- Project writes (`phronia init`/`update`) and host writes (`phronia dsh`)
  remain separate surfaces.
- A plugin that is installed but never ran is reported as absent evidence, not
  as healthy. Evidence from a different adapter or context schema is reported
  as schema drift and does not upgrade capability.
- `@phronia/dsh` is versioned with `@phronia/core` and `@phronia/cli`.
  Release-script lockstep for the third package is completed in Phase 3.
- `doctor` gains one `context.shellIdentity` feature line for every platform,
  derived from the same matrix; this is additive and does not change existing
  availability.
- Phase 2 evidence extends the same record with `tools/pre-execute`,
  `subagent/end`, and `commands`, plus `subagentContext`, `dispatchAdmission`,
  `wait`, `commands`, and `subagentBackground` capabilities. There is no
  parallel mechanism.
- `doctor --platform dsh --fix` repairs project dsh template drift only
  (missing or pristine files). It keeps user-modified files and never writes a
  dsh profile.

## References

- `packages/dsh-plugin/src/{index,context-bridge,messages,session-env,handshake,subagent,wait,commands,compat}.ts`
- `packages/core/src/platform/{evidence,capabilities,features}.ts`
- `packages/cli/src/commands/{dsh,doctor,init}.ts`
- `.phronia/tasks/12-02-dsh-parity/design.md` sections 5, 7, 9
- `.phronia/tasks/12-02-dsh-host-plugin-foundation/design.md`
