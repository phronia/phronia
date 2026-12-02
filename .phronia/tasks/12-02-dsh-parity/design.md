# Design: DeepSeek Harness parity with ZCode

## 1. Status and scope

- Parent task: `12-02-dsh-parity`.
- This document is the review gate for implementation. Children must not start
  until this design and `implement.md` are accepted.
- This is a terminal-state design. A shortcut that would require a later
  migration, duplicate context logic, or an unverifiable capability claim is a
  defect, not a phase.

## 2. Non-negotiable principles

1. **One source of context truth.** `@phronia/core/context` decides blocks,
   mutations, and effects. The dsh plugin translates; it never reimplements
   workflow, task, or spec rules.
2. **Declared capability, proven at runtime.** The static matrix is the
   fail-closed baseline. A plugin may upgrade capability only by writing
   evidence that names the events it actually supports.
3. **No silent no-op.** Every unavailable feature returns a diagnostic and a
   doctor reason with a next step.
4. **Project writes and host writes are separate.** `phronia init` writes only
   the project. Installing into a dsh profile is an explicit command.
5. **The harness is versioned.** dsh is a developer preview; behavior lives in
   adapter shards and plugin engine ranges, never in scattered `if (dsh)`.
6. **Fail closed on uncertainty.** Unknown harness versions, unknown plugin
   API, schema mismatch, and unverified deny paths are unsupported or
   degraded, never guessed.
7. **No parallel compatibility mechanism.** dsh uses the existing adapter,
   handshake, capability, feature, and context contracts. Do not add a
   dsh-specific side channel.
8. **Every published package is lockstep.** `@phronia/dsh` is versioned and
   released with `@phronia/core` and `@phronia/cli`.

## 3. Layering and dependency rules

```text
+--------------------------------------------------------------+
| Project assets (init/update, no runtime code)                |
| .agents/skills, .dsh/skills, .dsh/DSH.md, .phronia/          |
+--------------------------------------------------------------+
| Host bridge: @phronia/dsh (Cordis plugin, profile-scoped)    |
| agent/pre-step, tools/pre-execute, subagent/end, shellEnv,   |
| commands, handshake                                          |
+--------------------------------------------------------------+
| Core: @phronia/core                                          |
| context plan, state, tasks, platform matrix, adapters,       |
| features, handshake readers                                  |
+--------------------------------------------------------------+
```

Dependency rules:

- `@phronia/core` MUST NOT import `@phronia/dsh` or any `@deepseek-ai/*`
  package.
- `@phronia/cli` MUST NOT import `@phronia/dsh`; it only generates project
  assets and invokes the dsh CLI for install/status.
- `@phronia/dsh` MAY import `@phronia/core` types in development, but at
  runtime it talks to the project through the versioned `phronia context`
  JSON contract. No runtime dependency on core.
- `@phronia/dsh` declares `@deepseek-ai/*` as optional peers; it must not
  bundle a second copy of the host runtime.
- Project assets are data; they contain no duplicated context logic.

## 4. Component map

### Core (`packages/core/src/platform`, `packages/core/src/context`)

| File | Change |
| --- | --- |
| `platform/capabilities.ts` | Add dsh base entry (already exists), dsh adapter overrides, and a runtime-evidence merge function |
| `platform/registry.ts` | Add `dsh@v1`, `dsh@v2`, and an explicit unverified-version gap |
| `platform/probe.ts` | Add `dsh --version` |
| `platform/manifest.ts` | Add a typed reader/writer for plugin evidence at `.phronia/.runtime/harness/dsh.plugin.json` |
| `platform/features.ts` | Accept optional runtime evidence; keep the fail-closed default |
| `context/*` | No dsh branches. Add golden tests only; add an envelope only if the plugin needs one (it does not; it consumes JSON) |

### CLI (`packages/cli/src`)

| File | Change |
| --- | --- |
| `configurators/dsh.ts` | Write entry skills, role skills, `.dsh/DSH.md`; no hooks/settings/agents |
| `templates/dsh/agents/phronia-{implement,check,research}.md` | Child-only role prompts with recursion guard and pull prelude where applicable |
| `templates/dsh/DSH.md` | Two-mode capability table (project-only vs plugin) |
| `templates/workflow/workflow.md` | Move dsh from inline blocks to sub-agent blocks; capability-aware dispatch text |
| `templates/workflow/scripts/common/workflow_phase.py` | Generic dispatch-mode resolution for dsh; read plugin evidence |
| `templates/workflow/scripts/common/active_task.py` | Nested-host identity precedence; `DSH_PHRONIA_CONTEXT_ID` |
| `commands/dsh.ts` (new) | `phronia dsh install/status/update/uninstall` |
| `commands/doctor.ts` | Report plugin evidence and feature reasons |
| `commands/init.ts` | `--dsh` writes project assets; `--with-dsh-plugin` opt-in |
| `cli/index.ts` | Register `phronia dsh`; static flags |

### New package (`packages/dsh-plugin`)

| Path | Responsibility |
| --- | --- |
| `package.json` | `@phronia/dsh`, ESM, `dsh.bundle.patch`, `engines.dsh`, optional peers |
| `cordis.patch.yml` | One insert row for the plugin |
| `src/index.ts` | `apply(ctx, config)`, service injection, lifecycle |
| `src/context-bridge.ts` | Build `ContextRequest`, spawn project `phronia context`, parse plan |
| `src/messages.ts` | Render blocks to dsh messages; digest and dedupe |
| `src/session-env.ts` | `shellEnv.register` for `DSH_PHRONIA_CONTEXT_ID` |
| `src/subagent.ts` | `tools/pre-execute` context attachment and admission |
| `src/wait.ts` | `phronia_wait` tool over `subagent/end` |
| `src/commands.ts` | `/phronia-status`, `/phronia-finish`, `/phronia-doctor` |
| `src/handshake.ts` | Write/read plugin evidence |
| `src/config.ts` | Enable, project-root markers, byte budget, skip keyword, CLI override |
| `src/compat.ts` | Harness/plugin API matrix and feature flags |
| `test/*` | Fake Cordis context, contract fixtures, degrade cases |

### Docs and specs

- `docs/adr/00xx-dsh-host-plugin.md`
- `docs/platform-matrix.md` (generated)
- `.phronia/spec/cli/backend/platform-integration.md`
- `.phronia/spec/cli/backend/adapter-generations.md`
- `.phronia/spec/cli/backend/release-process.md`
- `packages/cli/src/templates/common/bundled-skills/phronia-meta/references/platform-files/platform-map.md`
- `docs-site/advanced/multi-platform.mdx` (submodule; commit submodule first)
- A migration guide under `docs-site` or `docs/`.

## 5. Contracts

### 5.1 Context contract reuse

The plugin MUST reuse `ContextRequest`/`ContextResponse` v1 from
`packages/core/src/context/types.ts`. The established `phronia context` CLI
interface is flags plus the raw harness payload on stdin, not a full request
object:

```bash
phronia context --event <event> --platform dsh [--adapter <id>] \
  --project-root <root> --input - --json
```

The plugin builds a request-shaped object internally for its own
event/platform/session facts, sends the raw harness payload on stdin, and the
core constructs the `ContextRequest` from the flags and payload. This avoids a
second CLI path and keeps contract replay valid.

No custom dsh schema. A context schema change is a core version bump and a
plugin compatibility gate.

### 5.2 Event mapping

| dsh event | Context event | Notes |
| --- | --- | --- |
| `agent/pre-step` on a main session, step 1 | `session-start` | Inject once, then keep the workflow breadcrumb current |
| `agent/pre-step` on a main session, step > 1 | `user-prompt` | Re-evaluate state; dedupe by digest |
| `agent/pre-step` on a subagent session | `subagent-spawn` | Primary push path for child task context (first step) |
| `tools/pre-execute` for a subagent tool | `subagent-spawn` | Admission only: `allow` / `deny` / `ask` / `cancel`; never attaches context or rewrites arguments |
| `tools/pre-execute` for a shell tool | `pre-shell` | Optional guard/identity; shell env is the primary identity path |
| `subagent/end` | — | Wait-tool settlement only |

### 5.3 Response mapping

| Context response | dsh mapping |
| --- | --- |
| `blocks` | User message(s) wrapped in `<system-reminder>`, delivered at the child's first `agent/pre-step`; pre-tool cannot attach context |
| `mutations.op = "deny"` | `tools/pre-execute` returns `{kind:"deny", reason}` (or `{kind:"ask", reason}` when the host/profile requires approval); include the reason and next steps |
| `mutations.op = "set-prompt"` / `"prepend-prompt"` | dsh forbids argument rewriting; emit a diagnostic and deliver the plan's blocks at the child's first step instead |
| `mutations.op = "set-env"` | Prefer `shellEnv` at registration; ignore event-scoped env mutations with a diagnostic |
| `effects.type = "marker"` | Write under the project root if absent; never overwrite |
| `effects.type = "shell-ticket"` | Not required for dsh; `DSH_PHRONIA_CONTEXT_ID` is the identity |
| `effects.type = "env-export"` | Not applicable; diagnostic |
| `degraded` | Log once per session; never fail the turn for a degraded plan unless it contains a deny |

`tools/pre-execute` decisions are exactly `allow | deny | cancel | ask`.
`accept`/`additionalContexts` are post-tool fields and must not be used here.

### 5.4 Handshake schema

Location: `.phronia/.runtime/harness/dsh.plugin.json` (machine-local,
gitignored). Written by the plugin on load and when capabilities change.

```json
{
  "schemaVersion": 1,
  "platform": "dsh",
  "adapterId": "dsh@v2",
  "harnessVersion": "0.2.2-rc.5",
  "projectRoot": "/abs/project",
  "plugin": {
    "id": "@phronia/dsh",
    "version": "x.y.z",
    "apiVersion": "1",
    "contextSchemaVersion": 1
  },
  "events": [
    "agent/pre-step",
    "tools/pre-execute",
    "subagent/end",
    "shell/env",
    "commands"
  ],
  "capabilities": {
    "sessionStart": true,
    "workflowState": true,
    "subagentContext": true,
    "dispatchAdmission": "block",
    "shellIdentity": true,
    "wait": true,
    "commands": true,
    "subagentBackground": "supported"
  },
  "at": "2026-12-02T00:00:00.000Z"
}
```

Rules:

- The plugin writes only if a `.phronia` root exists.
- No prompt, task text, or secret is recorded.
- A missing handshake means "plugin absent/not loaded", not "assume it
  works".
- A handshake with a different `adapterId` than the selected adapter is
  `schema-drift`.
- A handshake with a different `contextSchemaVersion` than the core's is
  incompatible; the plugin must refuse to inject and report it.

### 5.5 Runtime capability overlay

`capabilitiesFor(platform, adapterId)` remains the static profile. Add a
separate, explicit overlay:

```ts
interface RuntimeHostEvidence {
  platform: "dsh";
  adapterId: string;
  harnessVersion: string | null;
  plugin: { id: string; version: string; apiVersion: string; contextSchemaVersion: number };
  events: readonly string[];
  capabilities: {
    sessionStart?: boolean;
    workflowState?: boolean;
    subagentContext?: boolean;
    dispatchAdmission?: "block" | "ask" | "inject";
    shellIdentity?: boolean;
    wait?: boolean;
    commands?: boolean;
    subagentBackground?: "supported" | "foreground-only" | "unknown";
  };
  at: string;
}

function resolveCapabilities(
  platform: PlatformId,
  adapterId?: string | null,
  evidence?: RuntimeHostEvidence | null,
): AdapterCapabilityProfile;
```

Overlay rules:

- Start from `capabilitiesFor(platform, adapterId)`.
- `agent/pre-step` in `events` upgrades `sessionStart` and `workflowState`
  to a `plugin` mechanism.
- `tools/pre-execute` upgrades `subagentContext` to a `plugin` mechanism and
  sets `hookPolicy` from `dispatchAdmission` (`block` / `ask` / `inject`).
- `shell/env` upgrades `shellIdentity` to a `config` mechanism naming
  `DSH_PHRONIA_CONTEXT_ID`.
- `agentDefinitions` stays `native("skills")` unless dsh adds a declarative
  preset/catalog surface.
- Sub-agent dimensions for dsh: `parallel` / `inherited` / `isolated`.
  Coordinator mode remains unavailable because it requires `per-task`
  workspace.
- No evidence never upgrades anything.

`featureStatus(platform, feature, options?)` accepts the same evidence and
returns a reason when a feature needs a plugin event that is absent.

### 5.6 Adapter shards

| Adapter | Range | Envelopes (conceptual) | Notes |
| --- | --- | --- | --- |
| `dsh@v1` | `>=0.1.0-rc.6 <0.2.0` | `agent/pre-step`, `tools/pre-execute`, `subagent/end`, `shell/env` | Plugin API 0.1.x; background semantics differ |
| `dsh@v2` | `>=0.2.0-rc.1 <0.3.0` | same event names | `run_in_background` removed at 0.2.1-alpha.2; control tools and native yield later |
| unverified | `>=0.3.0` or unparsable | none | `unsupported`, no fallback |

The adapter's `envelopes` document what the bridge can emit, not a promise
that a plugin is installed. Runtime availability comes from evidence.

### 5.7 Plugin package manifest

```json
{
  "name": "@phronia/dsh",
  "version": "<lockstep>",
  "type": "module",
  "main": "./lib/index.js",
  "exports": { ".": "./lib/index.js", "./package.json": "./package.json" },
  "files": ["lib", "cordis.patch.yml"],
  "dsh": {
    "manifestVersion": 1,
    "bundle": { "patch": "cordis.patch.yml" }
  },
  "engines": { "dsh": ">=0.1.0-rc.6 <0.3.0" },
  "peerDependencies": {
    "@deepseek-ai/cordis": "*",
    "@deepseek-ai/dsh-llm": "*",
    "@deepseek-ai/dsh-tools": "*",
    "@deepseek-ai/dsh-commands": "*",
    "@deepseek-ai/dsh-shell-env": "*",
    "@deepseek-ai/dsh-subagent": "*",
    "@deepseek-ai/dsh-session-projection": "*"
  },
  "peerDependenciesMeta": {
    "@deepseek-ai/cordis": { "optional": true },
    "@deepseek-ai/dsh-llm": { "optional": true },
    "@deepseek-ai/dsh-tools": { "optional": true },
    "@deepseek-ai/dsh-commands": { "optional": true },
    "@deepseek-ai/dsh-shell-env": { "optional": true },
    "@deepseek-ai/dsh-subagent": { "optional": true },
    "@deepseek-ai/dsh-session-projection": { "optional": true }
  }
}
```

`cordis.patch.yml`:

```yaml
- insert:
    - id: phronia-dsh
      name: "@phronia/dsh"
```

The plugin declares the services it reads in `inject` (`commands`, `shellEnv`,
`subagents`, `tools`, `sessionProjections`). Cordis throws when a service is
read without injection; standard profiles provide all five, and a custom
minimal profile missing one leaves the plugin pending rather than crashing.

### 5.8 Workflow dispatch mode

Reuse the proven Codex dispatch-mode pattern instead of a dsh-only branch:

- `resolve_effective_platform("dsh")` returns `dsh-sub-agent` when native
  dispatch is available (always after Phase 0), or `dsh-inline` when
  configured or unsupported.
- `platforms.dsh.dispatch_mode: auto | sub-agent | inline` in
  `.phronia/config.yaml` overrides the default.
- The `dsh-sub-agent` block carries an explicit host-capability line:
  `phronia_wait=yes|no`, `subagent_background=supported|foreground-only`.
  The text says: background + wait when both are available; otherwise
  foreground. The model reads a concrete flag; it does not guess.
- `workflow_phase.py` reads the plugin evidence to render the flag. Absence
  of evidence renders `no` / `foreground-only`.
- The Codex-specific naming is generalized in a small helper so both platforms
  share the same resolution rules.

## 6. Data flows

### 6.1 Session start and per-turn state

```text
dsh agent/pre-step
  -> plugin reads agent cwd + session id
  -> find nearest .phronia
  -> phronia context --event session-start|user-prompt --platform dsh --json
  -> plan.blocks -> <system-reminder> message
  -> digest compare with last injected digest
  -> step 1: prepend to inbox; later: insert into messages
  -> compacted? re-inject from projection state
  -> write plugin evidence on first successful call
```

Failure: if the CLI is missing or returns invalid JSON, the plugin logs one
diagnostic and stops injecting for the session. It does not block the turn.

### 6.2 Sub-agent dispatch and admission

```text
dsh tools/pre-execute (tool in toolNames.subagent)
  -> parse prompt for "Active task:" + role
  -> phronia context --event subagent-spawn --platform dsh --json
  -> plan:
       deny? -> decision {kind:"deny"|"ask", reason}
       else -> decision {kind:"allow"}; cache the plan by role+task
  -> no context attachment and no argument rewriting here

dsh agent/pre-step on the child (first step)
  -> use the cached plan, or call subagent-spawn if absent
  -> inject blocks as a <system-reminder> user message
  -> the role skill pull prelude remains the no-plugin fallback
```

The plugin never rewrites arguments. A prompt mutation in the plan is
recorded as a diagnostic; the blocks are still delivered at the child's first
step.

### 6.3 Shell identity

```text
dsh shellEnv.register
  -> resolve(execution) reads execution.agent.session.header.id
  -> emit DSH_PHRONIA_CONTEXT_ID = dsh_<sanitized session id>
  -> core active_task resolves DSH_PHRONIA_CONTEXT_ID before PHRONIA_CONTEXT_ID
  -> without the plugin, DSH_SHELL=1 + DSH_SESSION_ID provides the same
     precedence via the canonical env table
```

### 6.4 Event-driven wait

```text
main dispatches subagent in background (only when evidence says supported)
  -> independent work
  -> phronia_wait(subagent_id or name)
  -> subscribe subagent/end for the direct child
  -> settle on completed; fail closed on error/aborted/refusal/max-tokens/unknown
  -> return the child's resolved id + terminal state + report path
```

If background is not supported, the workflow dispatches foreground and does
not call the wait tool. No sleep, no polling, no job_output.

### 6.5 Install, upgrade, uninstall

```text
phronia init --dsh
  -> project assets only
  -> print: dsh plugin --profile <p> add @phronia/dsh

phronia dsh install --profile web [--profile headless]
  -> resolve dsh binary
  -> dsh plugin --profile <p> add @phronia/dsh
  -> idempotent: already installed -> update/verify
  -> restart notice

phronia dsh status
  -> read handshake per project
  -> optionally query dsh plugin list
  -> report plugin version, adapter, harness, events

phronia dsh update / uninstall
  -> dsh plugin --profile <p> update|remove @phronia/dsh
  -> never touch project assets
```

## 7. Compatibility matrix

| Axis | Values | Gate |
| --- | --- | --- |
| Core context schema | 1 | Plugin refuses to inject on mismatch |
| Adapter | `dsh@v1`, `dsh@v2` | Unknown -> unsupported |
| Harness | 0.1.x, 0.2.x | Probe + semver range |
| Plugin API | `apiVersion: "1"` | Plugin evidence includes it; future bump requires a shard |
| Plugin package | lockstep with core/cli | Release preflight |
| Profile | web, headless, tui, desktop | Per-profile install; missing plugin -> degraded |

A version is supported only when all three agree: adapter range, plugin
`engines.dsh`, and evidence `apiVersion`. Any disagreement is visible in
`doctor`.

## 8. Failure and degradation policy

| Failure | Behavior |
| --- | --- |
| Plugin absent | Pull-based role skills; foreground dispatch; doctor reason |
| Project CLI missing | One diagnostic; no injection; foreground dispatch |
| Context build degraded | Inject what exists; log once; never block |
| Context schema mismatch | No injection; deny decisions fail closed; doctor error |
| Unknown dsh version | `unsupported`; no shard reuse |
| Handshake adapter mismatch | `schema-drift`; no capability upgrade |
| Profile lacks `sessionProjections` | Basic injection still works; dedupe falls back to per-turn digest |
| `tools/pre-execute` unsupported | `hookPolicy: inject`; role skill prelude is the fallback |
| Deny path unverified | Treat as `ask` or `inject`; never claim `block` |
| Wait tool unavailable | Foreground dispatch; workflow text says so |
| Background unsupported | Foreground dispatch; no wait call |

No failure path may silently return success.

## 9. Security and privacy

- The plugin invokes the project CLI with `execFile` (argv, no shell),
  scrubbed environment, and a bounded timeout.
- The request contains task paths and prompts because the core needs them;
  it is passed on stdin, not on the command line or in logs.
- The handshake stores ids, versions, event names, and timestamps only.
- Diagnostics never include task text, prompts, or secrets.
- The plugin writes only `.phronia/.runtime/harness/dsh.plugin.json` inside
  the project. Profile writes happen only through explicit `phronia dsh`
  commands.
- Deny reasons are model-visible and user-safe; no secrets.

## 10. Performance budgets

- Plugin load: < 50 ms (no network, no heavy imports).
- Context build + CLI spawn: p50 < 150 ms, p95 < 400 ms.
- Injection frequency: step 1 and state changes only; digest dedupe skips
  unchanged turns.
- `phronia_wait`: event-driven; zero polling; abortable.
- No process spawn on every tool call; only on subagent/shell events that
  need a decision or identity.
- Optional in-process fast path (later): if the project has
  `@phronia/core` resolvable, imports are allowed behind a feature flag and a
  schema check. The CLI spawn remains the reference path.

## 11. Testing strategy

### Unit

- Core: adapter selection (`dsh@v1/v2`, unknown), probe parsing, evidence
  parsing, overlay, `featureStatus` reasons, schema drift.
- CLI: dsh configurator (role skills, no hooks/settings/agents, byte parity),
  `doctor` with/without evidence, `phronia dsh` commands, init flags,
  workflow dispatch-mode rendering.
- Plugin: fake Cordis context; event mapping; message rendering/dedupe;
  deny/ask mapping; shell env resolution; wait settlement; degrade on missing
  services; handshake write.

### Contract and golden

- Golden `phronia context` JSON for dsh session-start, user-prompt,
  subagent-spawn, pre-shell.
- Plugin consumes schema v1 and rejects a mismatched schema.
- Workflow golden output for `dsh-sub-agent` and `dsh-inline`.
- No test requires network or a real profile by default.

### Integration (gated)

- `DSH_E2E=1`: install a pinned dsh version into a temp `DSH_HOME`, install
  `@phronia/dsh` into a temp profile, run a scripted session, assert
  breadcrumb injection, role dispatch, admission, and wait.
- Matrix: at least one 0.1.x and one 0.2.x host; the 0.2.1-alpha.2
  `run_in_background` removal is covered explicitly.

### Regression

- All 21 other platforms: matrix check, configurator parity, workflow
  routing, release preflight.
- `phronia platforms --check`, `pnpm verify`, `pnpm test:contract`,
  `pnpm test:parity`, `pnpm test:idempotence`.

## 12. Release and packaging

- Add `packages/dsh-plugin` to the pnpm workspace (already covered by
  `packages/*`).
- Root `build`, `test`, `lint`, and `typecheck` include it.
- `.omv/targets.toml` gets a version target for `packages/dsh-plugin/package.json`.
- `release-preflight.js` becomes a three-package lockstep check; the publish
  plan includes `@phronia/dsh`.
- `.github/workflows/publish.yml` publishes all three packages.
- Version invariants: core = cli = dsh plugin; same dist-tag.
- `engines.dsh` is checked against adapter shard ranges by a test.
- The plugin package includes `lib/` and `cordis.patch.yml`; no source maps
  that leak absolute paths.

## 13. Migration: ZCode to dsh

1. Keep `.zcode` and `.phronia` as-is; run `phronia init --dsh`.
2. Install the plugin per profile:
   `phronia dsh install --profile web --profile headless`.
3. Restart dsh; run `phronia doctor --platform dsh` and confirm the plugin
   evidence and feature availability.
4. Run one low-risk task in dsh; confirm session start, per-turn state,
   dispatch, and finish-work.
5. Only then remove `.zcode` and run `phronia update`; project uninstall never
   removes a profile plugin.
6. Rollback: `phronia dsh uninstall --profile <p>`; dsh falls back to
   foreground/pull; project assets remain valid.

## 14. Alternatives rejected

| Alternative | Why rejected |
| --- | --- |
| Project-local `--patch` plugin as the primary path | Launch friction; module resolution stays profile-relative; fragile across upgrades. Fallback only. |
| Import `@phronia/core` in the plugin as the primary path | Version skew between profile plugin and project. CLI spawn is version-faithful; in-process is an optional fast path. |
| Copy Trellis's flat dsh configurator | No harness-version axis; would recreate the debt we left Trellis to avoid. |
| Rely on `AGENTS.md` only | No per-turn state, no dispatch admission, no shell identity. |
| Auto-install the profile plugin from `init` | Writes outside the project without explicit consent. |
| Reuse `dsh-trellis` directly | Trellis-branded, different context contract, different release cadence. We borrow the proven patterns, not the package. |
| Claim coordinator support now | dsh subagents inherit the workspace; per-task worktrees need our own dispatch tool. |

## 15. Anti-debt invariants (must be enforced by tests)

1. Context decisions exist only in `@phronia/core/context`.
2. Platform behavior comes from the matrix + adapter + evidence; no new
   platform booleans.
3. Every unavailable feature has a diagnostic and a doctor reason.
4. `init` never writes a dsh profile.
5. Every adapter shard has a semver range and a contract fixture.
6. Every optional bridge has a handshake and a degraded mode.
7. The plugin never claims prompt rewriting; it attaches context.
8. Node and Python communicate only through the versioned JSON contract.
9. No shell interpolation; no secret/task text in logs.
10. Every new behavior has a test; no TODO/FIXME without a linked task.
11. Docs, spec, and generated matrix change in the same commit as the code.
12. All published packages are version-locked.

## 16. Phase exit criteria and child mapping

| Phase | Child task | Exit criteria |
| --- | --- | --- |
| 0 | `dsh-native-subagent-baseline` | Role skills, identity precedence, CLI adapter, workflow routing, adapter shards, doctor baseline |
| 1 | `dsh-host-plugin-foundation` | Plugin package, pre-step injection, shell env, handshake, doctor evidence, install/status |
| 2 | `dsh-host-plugin-subagent-wait-commands` | Push sub-agent context, deny/ask admission, `phronia_wait`, commands, background/foreground rendering |
| 3 | `dsh-version-matrix-and-docs` | 0.1/0.2 matrix, e2e harness, release lockstep, docs/ADR/migration, spec updates |

The parent task owns cross-child acceptance, final integration review, and
the decision log. It does not implement directly.

## 17. Decision log

- **D1:** Parity path is a profile-scoped Cordis plugin, not a project-local
  patch. Reason: dsh has no project-level plugin install and `--patch` does
  not change module resolution.
- **D2:** The plugin calls the project `phronia context` CLI. Reason: version
  fidelity; a profile plugin cannot know the project's core version.
- **D3:** Runtime capability comes from a handshake, not from file existence.
  Reason: fail closed; a stale plugin must not look healthy.
- **D4:** dsh gets adapter shards and an `engines.dsh` gate. Reason: developer
  preview with breaking API changes.
- **D5:** Dispatch admission is `block` only when deny/ask is verified;
  otherwise `inject`. Reason: never overclaim.
- **D6:** Coordinator stays unsupported until a per-task-workspace dispatch
  tool exists. Reason: dsh subagents inherit the workspace.
- **D7:** `@phronia/dsh` is a published package in lockstep with core/cli.
  Reason: a side artifact would drift and break the release invariants.
