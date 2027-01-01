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
- Cordis services must be declared in `inject`; reading a service property
  without injection throws. The plugin declares `commands`, `shellEnv`,
  `subagents`, `tools`, and `sessionProjections`, which the standard
  web/headless/tui/desktop profiles provide. A custom minimal profile missing
  one leaves the plugin pending rather than crashing.
- The dispatch pipeline reads `.phronia/.runtime/harness/dsh.plugin.json` and
  resolves `hookPolicy` through `resolveCapabilities`; that is what turns
  `dispatchAdmission: block` into a real pre-tool deny. Without evidence, dsh
  stays `inject` and a refusal degrades to a workspace guard.
- The `agent/pre-step` listener injects an identified user message into the
  `enter` decision's `messages`; mutating the event payload has no effect.
- Service methods are invoked on their service to preserve `this`; the wait
  tool declares the host-required `output.render`.
- Phase 3 hardens and releases the same design:
  - `dsh@v1`, `dsh@v2`, and `dsh@v3` replay `session-start`, `user-prompt`,
    `subagent-spawn`, and `pre-shell` fixtures under
    `packages/testing/fixtures/contract/`. A version outside the shard ranges
    is `unsupported`; an evidence adapter mismatch is `schema-drift`.
  - `packages/dsh-plugin/package.json` `engines.dsh` is asserted equal to the
    union of the core adapter ranges.
  - The background mapping is the data table `DSH_BACKGROUND_MATRIX`; an
    unlisted version is `unknown`.
  - `DSH_E2E=1 pnpm --filter @phronia/dsh test:e2e` is a gated, honest
    real-host harness: temporary `HOME` + `DSH_HOME` profile, local `file:`
    install (or `DSH_E2E_PLUGIN_SPEC`), scripted headless session, and
    assertions over host evidence/transcripts. It skips with a printed reason
    when `dsh` is absent and fails when `DSH_E2E_REQUIRED=1`. `DSH_E2E_PATCH`
    supplies a host model patch (for example PhantomQoder `deepseek-flash`).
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

## Real-host acceptance corrections

The first real `dsh 0.2.2-rc.5` acceptance run exposed Cordis and host details
that the fake-host tests did not cover. The implementation and this ADR now
record them:

- A plugin must list every service it reads in `inject`; otherwise Cordis
  throws on the first property access. The standard profiles provide all five
  services; a non-standard minimal profile leaves the plugin pending.
- `tools/pre-execute` is admission-only. The host decision is
  `allow | deny | cancel | ask`; `additionalContexts` belongs to post-tool
  decisions and is not available there.
- `agent/pre-step` delivery is the `enter` decision's `messages` array. The
  listener must return a new decision with an identified `UserMessage`; payload
  mutation is ignored.
- The dispatch policy reads host evidence. `buildDispatchFacts` and
  `buildSubagentSpawn` call `readHostEvidence` + `resolveCapabilities`, so a
  plugin's `dispatchAdmission: block` produces a real deny. Without evidence,
  dsh resolves to `inject` and a refusal becomes a workspace guard.
- Service registration methods retain their receiver (`ctx.shellEnv.register`,
  `ctx.commands.register`); detached calls lose `this`.
- `ToolDefinition.output` requires a `render` function in addition to the
  schema.
- dsh `0.2.2` has no `run_in_background` subagent parameter. The subagent is
  still continuable, so a headless parent that ends its turn before settlement
  may not produce a child transcript; the E2E version matrix must use the
  host's wait path (`phronia_wait`) rather than assuming the older foreground
  form. This is an E2E scenario follow-up, not a plugin API gap.

## DeepSeek Harness 0.4 compatibility

Installed `0.4.0-rc.2` sources were audited before widening the declaration.
`dsh@v3` covers `>=0.4.0-rc.2 <0.5.0-0`; 0.3.x and prereleases below rc.2 remain
unsupported. The core adapter selection and plugin compatibility matrix both
use prerelease-aware ranges, so the declared engine is the exact union of
registered shards.

The 0.4 command registry constructs `CommandInvocation` with `rawInput` and
requires handlers to return `{ kind: "success" | "error", text? }`. The plugin
keeps legacy command bodies as text and wraps them only for `dsh@v3`; its
invocation reader accepts `rawInput` as well as the older argument fields.
Working directory reads prefer the optional `workingDirectory.get(session)`
service and fall back to payload/header cwd when absent. Compaction detection
searches `agent.session.deriveMessages()` first, retaining the legacy
projection service shortcuts when available.

`startActivation`, `subagent/end`, and the native `subagent` tool's
`allow/deny/ask` admission contract still match the plugin's existing
structural interfaces. On 0.4 the native tool starts an activation and
delivers results to the parent; the plugin records its asynchronous background
mode as supported.

## `agent/pre-step` payload is read-only

`agent/pre-step` is a Cordis waterfall over a shared event payload. A plugin
must treat that payload as read-only input: model-visible input is delivered
only through the returned `enter` decision's `messages` array, and every
injected message must be a complete identified `UserMessage`.

The 2612.31.1 plugin violated this by calling `applyPhroniaMessage()` before
`next()`, which built `{ role: "user", content }` and wrote it into
`payload.messages` (or the `payload.inbox` API). That object has no `id` and
no `source`. In the desktop and web standard presets, `dsh-tool-skill` and
`dsh-agent-instructions` run downstream of the profile-level plugin and read
`message.source.kind` on every message, so the bare object caused
`TypeError: Cannot read properties of undefined (reading 'kind')` and failed
the turn before any model request. Headless profiles registered those listeners
earlier; they captured the original `payload.messages` array, which
`applyPhroniaMessage` replaced rather than mutated, masking the bug.

Invariants now enforced by the plugin and its tests:

- The plugin never writes the event payload (`messages`, `inbox`, or any other
  field). Payload mutation is also ignored by the host for delivery.
- Phronia context is injected only through `injectPhroniaDecision()` into the
  decision `messages`, for both the main session and subagent first steps.
- `phroniaMessage()` is the sole constructor for injected messages; each has
  `id: randomUUID()`, `role: "user"`, content blocks, and
  `source: { kind: "phronia" }`.
- Child context resolution returns rendered context to the pre-step adapter;
  it never constructs host messages or mutates the payload.
- Tests deep-freeze the payload through the pre-step handler and run a strict
  downstream listener that reads `message.source.kind` for every message; the
  frozen write and the source read both fail if payload mutation returns.

## Terminal dispatch handle and settlement ledger

The 2612.2.3 acceptance proved context/admission/child-context but exposed a
terminal-state race: the native `subagent` tool returns only a display name,
the host `subagents` service has no replayable settlement for a plain child,
and `subagent/end` is live-only. A parent that waited after the child settled
could only time out. The follow-up (12-03) makes Phronia own both the dispatch
handle and the settlement record.

**Host API proof (dsh 0.2.2-rc.5).** The installed source confirms:

- `ctx.subagents.startActivation(spec)` is public. It returns
  `SubagentActivation { childId, name, messageId?, result, dispose() }`, so a
  real child session id is available without text parsing.
- `@deepseek-ai/dsh-tool-subagent` calls that same API and returns only
  `{ kind, name }`; its result does not expose the child id.
- `subagent/end` carries `SubagentRunEndInfo` with `id` (the child session
  id), `parentSessionId`, `runId`, `provider`, `local`, `stopReason`, and an
  optional `lastAssistantMessage`. `stopReason` is
  `completed | aborted | error | max-tokens | refusal`.
- The parent `subagent/catalog` projection maps child id -> name; the public
  `ctx.subagents.listDescendants(rootSessionId)` reads it. Discovery is a
  single catalog read, not a settlement replay.

**Decision.**

- `phronia_dispatch` is registered only when
  `typeof ctx.subagents.startActivation === "function"`. It evaluates
  `phronia context --event subagent-spawn` first; a deny returns a
  model-visible result and starts no child. An allow starts exactly one child
  through the public API and returns `{ childId, name, state: "started" }`.
  The returned id is host-proven; the native `subagent` display name is never
  used as an id. A missing API/provider fails closed with a reason.
- A plugin-global `SettlementLedger` subscribes once to `subagent/end` in
  `apply` before any dispatch. It records `{childId, parentSessionId, name,
  state, reason, reportPath, at}` with no prompt/task text, is bounded (LRU),
  parent-scopes names, and is cleared on unload.
- `phronia_wait` is ledger-first: by child id, then parent-scoped name, then
  a single parent-catalog read, then live `subagent/end`. A recorded
  settlement returns immediately (including a wait after settlement); an
  unknown or cross-parent child fails closed with a reason. The host
  `timeoutMs` remains a last-resort guard. No polling, sleep, `job_output`, or
  repeated `list_agents`.
- The native `subagent` path stays the guarded fallback: `tools/pre-execute`
  admission and the child's first-step context remain, and the workflow only
  uses it when the capability line reports `phronia_dispatch=no`. The native
  path cannot produce a proven child id, so it is never wrapped in a fake
  handle.
- Evidence adds `dispatch: true` and the `tool/phronia_dispatch` label while
  keeping `wait: true` and `subagent/end`. The injected capability line is
  `Phronia dsh host: phronia_dispatch=yes|no; phronia_wait=yes|no;
  subagent_background=...`. `doctor` reports the tools and the fallback.
- Context policy is not duplicated: dispatch calls the project CLI and caches
  the allowed plan for the child's own `agent/pre-step`, exactly like the
  native admission path.

**Rejected alternatives.** Parsing free-form display text for an id (not
stable across runs); treating the native `subagent` result name as a session
id (unprovable); polling `list_agents` for settlement (forbidden and racy);
replaying host session logs from the plugin (duplicates persistence and adds
runtime cost). The public activation API makes all four unnecessary.

## References

- `packages/dsh-plugin/src/{index,context-bridge,messages,session-env,handshake,subagent,wait,commands,compat}.ts`
- `packages/core/src/platform/{evidence,capabilities,features}.ts`
- `packages/cli/src/commands/{dsh,doctor,init}.ts`
- `.phronia/tasks/12-02-dsh-parity/design.md` sections 5, 7, 9
- `.phronia/tasks/12-02-dsh-host-plugin-foundation/design.md`
