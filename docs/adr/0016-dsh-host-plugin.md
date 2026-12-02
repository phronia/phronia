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
- Phase 1 registers only `agent/pre-step` and `shellEnv`. `tools/pre-execute`
  admission, `phronia_wait`, host commands, and child-side injection remain
  Phase 2.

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
- Phase 2 can extend the same evidence record (`tools/pre-execute`,
  `subagent/end`, `commands`) without a parallel mechanism.

## References

- `packages/dsh-plugin/src/{index,context-bridge,messages,session-env,handshake}.ts`
- `packages/core/src/platform/{evidence,capabilities,features}.ts`
- `packages/cli/src/commands/{dsh,doctor,init}.ts`
- `.phronia/tasks/12-02-dsh-parity/design.md` sections 5, 7, 9
- `.phronia/tasks/12-02-dsh-host-plugin-foundation/design.md`
