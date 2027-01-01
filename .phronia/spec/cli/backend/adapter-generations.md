# Adapter Generations

Harness API generations (for example `opencode@v1` → `opencode@v2`) are a
first-class axis. A platform is a product; an adapter is one generation of that
product's plugin/hook API.

## 1. Scope / Trigger

Read this spec when a harness changes its plugin or hook contract, or when
adding a second generation to an existing platform. It covers the core adapter
registry, capability matrix, context contract, template shards, and the
init/update/doctor lifecycle.

OpenCode is the reference implementation: v1 uses
`experimental.chat.messages.transform` and a command-prefix identity; v2 uses
`session.hook("context")`, `tool.hook("execute.before")`, and
`OPENCODE_SESSION_ID`.

## 2. Signatures

Core (`packages/core/src/platform`):

```ts
selectAdapter(input: {
  platform: PlatformId;
  detection: DetectionResult;
  pin?: string | null;
  recorded?: string | null;
}): AdapterSelection;

adapterForRuntime(platform: PlatformId, adapterId?: string | null): HarnessAdapter;
capabilitiesFor(platform: PlatformId, adapterId?: string | null): AdapterCapabilityProfile;
```

CLI (`packages/cli/src`):

```ts
resolveAdapter(cwd: string, platform: PlatformId, options?: { probe?: boolean }): ResolvedAdapter;
collectPlatformTemplates(platformId: AITool, options?: { adapterId?: string }): Map<string, string> | undefined;
collectOpenCodeTemplates(adapterId?: string | OpenCodeTemplateOptions): Map<string, string>;
openCodeShardOwnedPaths(adapterId: OpenCodeAdapterId): readonly string[];
reconcileOpenCodeAdapter(cwd: string, adapterId: OpenCodeAdapterId, desired: ReadonlySet<string>): AdapterReconcileResult;
```

CLI surface: `phronia context --adapter <id>`.

## 3. Contracts

**Adapter identity**

- id: `<platform>@v<major>`; `harnessRange` is a semver range (`>=2.0.0 <3.0.0`).
- `envelopes` names what the shim can emit; `handshake()` reports
  `{ adapterId, apiVersion, supportedEvents }`.
- Capability overrides are keyed by adapter id. A platform without an override
  keeps its historical profile.

**Selection precedence**

```
config pin
  > successful probe + semver match
  > manifest.platforms.<id>.adapterId   (machine-local; only when probe is unavailable)
  > installed shard inferred from .template-hashes.json
  > fallback (opencode: v1, degraded)
```

A successful probe must beat a recorded value; otherwise upgrading the harness
keeps writing the old generation. Recorded/inferred values only exist to keep a
shared repo stable when the harness binary is absent (CI, fresh clone, another
machine).

**Context request**

- `platform.adapterId` drives tool-name normalization and the handshake.
- `hints.toolName`, `hints.agentType`, `hints.prompt`, `hints.sessionId`,
  `hints.taskRef`, `hints.filePath` are the transport-neutral fields shims fill.
- `phronia context` writes the handshake with
  `request.platform.adapterId ?? adapterForRuntime(platform).id`.

**Runtime plugin evidence (dsh Phase 1)**

A host plugin proves capability separately from shim invocation. `@phronia/dsh`
writes `.phronia/.runtime/harness/dsh.plugin.json` on its first successful
context call. The record carries `platform`, `adapterId`, `harnessVersion`,
`plugin { id, version, apiVersion, contextSchemaVersion }`, `events`,
`capabilities`, and `at` — never prompt or task text.

Core reads it through `readHostEvidence(root, platform)` and
`resolveCapabilities(platform, adapterId, evidence)`:

- no evidence, adapter mismatch, or context-schema mismatch -> the static
  fail-closed profile is returned unchanged;
- `agent/pre-step` -> `plugin` mechanism for `sessionStart` and
  `workflowState`;
- `shell/env` -> `config("DSH_PHRONIA_CONTEXT_ID")` for `shellIdentity`;
- `tools/pre-execute` -> `plugin` for `subagentContext`, with `hookPolicy`
  `block` only for a verified `dispatchAdmission: "block"` (the plugin records
  it only after the fake-host admission proof test; `ask` is recorded when the
  profile requires approval and is treated as `inject` by core);
- `subagent/end` + `commands` -> evidence-only capabilities (`dispatch`,
  `wait`, `commands`, `subagentBackground`) that `doctor` and the workflow
  consume; they do not add a core behavior binding beyond `subagentContext`.
  `dispatch: true` is recorded only when `phronia_dispatch` registered against
  a public `ctx.subagents.startActivation`; `wait: true` covers the ledger-first
  `phronia_wait`. The event list carries `tool/phronia_dispatch` as the plugin
  capability label while `subagent/end` proves the settlement listener.

`featureStatus` accepts the same evidence and reports
`requires @phronia/dsh <event>` plus the explicit install command when the
event is absent. `doctor` reports plugin presence, evidence age/staleness, and
adapter/context schema drift; it never upgrades capability from a handshake
alone.

**dsh version matrix (Phase 3)**

dsh is the second adapter-axis example after OpenCode. The shards are explicit
semver ranges; there is no newest-shard fallback:

| Adapter | Range | Background dispatch |
| --- | --- | --- |
| `dsh@v1` | `>=0.1.0-rc.6 <0.2.0-0` | `supported` (has `run_in_background`) |
| `dsh@v2` | `>=0.2.0-rc.1 <0.3.0-0` | `0.2.0.x` supported; `>=0.2.1` foreground-only |
| `dsh@v3` | `>=0.4.0-rc.2 <0.5.0-0` | `supported` (start-and-return activation with settlement notification) |
| unverified | anything else | `unknown` (workflow dispatches foreground) |

Rules:

- `packages/dsh-plugin/package.json` `engines.dsh` must equal the union of the
  shard ranges. `packages/cli/test/release-lockstep.test.ts` proves it by
  comparing `satisfiesRange` over both the engine and the shard union, not by
  string equality.
- Every generation replays `session-start`, `user-prompt`, `subagent-spawn`,
  and `pre-shell` fixtures under
  `packages/testing/fixtures/contract/dsh-{v1,v2,v3}-*`.
- A harness version outside every shard is `unsupported`; a handshake
  `adapterId` that differs from the selected adapter is `schema-drift`. Neither
  path upgrades capability.
- The background mode is a data table (`DSH_BACKGROUND_MATRIX` in
  `packages/dsh-plugin/src/compat.ts`), not an `if` tree. Adding a verified
  host version is a row, and an unlisted version stays `unknown`.
- Upper bounds end in `-0` so prereleases of the next unsupported minor do not
  leak into a shard when the host checks `engines.dsh` with
  `includePrerelease: true`. Core range matching is prerelease-aware and
  supports `||`; 0.3.x and 0.4 prereleases before rc.2 remain unsupported.
- `dsh@v3` records the verified 0.4 host contracts: command handlers accept
  `CommandInvocation.rawInput` and return a `CommandResult` envelope; live cwd
  prefers `workingDirectory.get(session)`; compaction visibility prefers
  `Session.deriveMessages()`; subagent classification uses
  `session.header.origin === "subagent"` and `header.parentSession` (side and
  rewind sessions stay on the main path). A child's 0.4 relay attribution
  prefix is stripped before role/task derivation so the admission-time plan
  cache is reused. If version probing is unavailable, command result
  adaptation follows the invocation shape instead of assuming the old
  string-only contract.

**Templates**

```
templates/opencode/
  base/agents/...              # generation-independent
  adapters/v1/{plugins,lib,package.json}
  adapters/v2/plugin.js        # built into _generated/shims/v2/phronia.js
```

A shard declares the project paths it owns. `update` removes a retired shard
file only when it is owned, tracked, and still byte-identical to its hash.
Modified files are kept and reported. `.opencode/package.json` is kept on disk
and unmanaged on v2.

**Identity**

- Shims set `PHRONIA_HOST` for shell children. Identity lookup reads that host's
  env entries only, so a nested harness cannot borrow the parent's session.
- OpenCode v2 shell children have `OPENCODE_SESSION_ID`; v1 has no verified env
  name and uses the shim's command prefix.

**Evidence identity**

- Adapter identity is a claim; capability events are observed facts.
  `dsh@unknown` means "the plugin could not resolve the runtime version", not
  "a different adapter". `resolveCapabilities` applies evidence when the
  reported adapter matches **or** is the unknown sentinel, after the platform
  and context-schema gates. A known, different adapter is still ignored.
- `doctor` / `dsh status` distinguish schema/context mismatch (drift), unknown
  identity (`adapterUnknown`, not drift, with a note that capability events
  still apply), and a known different adapter (drift).
- Runtime version probing lives in `packages/dsh-plugin/src/host-version.ts`:
  explicit config → `pluginPackages.packageOf("@deepseek-ai/dsh-app-boot")`
  (the package dsh's `getDshRuntimeVersion()` reads) → the same packages via
  module resolution → ancestor `node_modules` walk → `null`. Only versions
  accepted by `parseDshVersion` count; out-of-range versions are still
  recorded so evidence shows the real runtime.

**Host-plugin activation**

- dsh loads host plugin bundles per profile, not per workspace. A profile
  process may serve sessions from different working trees, so activation is a
  per-session property, never a load-time or cwd-based import decision.
- The plugin owns one `SessionProjectGate`:
  - `agent/pre-step` observes the live session cwd each turn and caches the
    root (including `null`);
  - `shell/env` and `phronia_wait` consume the cached answer; an unobserved
    session may use `session.header.cwd` once (creation-time metadata), then
    caches it;
  - no observation and no cwd means "not a Phronia session" (fail closed);
  - the cache is FIFO-bounded and cleared with the plugin.
- Surfaces must read this one authority instead of resolving the root
  independently: pre-step injection, child first-step injection,
  `phronia_dispatch`, `phronia_wait`, `/phronia-*` commands, evidence writes,
  and `DSH_PHRONIA_CONTEXT_ID`.
- `agent/pre-step` payloads are read-only input across the Cordis waterfall.
  A plugin never writes `payload.messages` or calls `payload.inbox`;
  model-visible context is delivered only through the returned `enter`
  decision's `messages` array, with every injected message identified by `id`
  and `source.kind` (for `@phronia/dsh`, `phroniaMessage()`).
- Outside a `.phronia` project the observable contract is: no session/per-turn
  injection and no evidence file; no `DSH_PHRONIA_CONTEXT_ID` in managed
  shells; dispatch and wait return a structured "no .phronia project root"
  result; `/phronia-*` commands return the same reason; native subagent
  dispatch is untouched.
- Tool schemas (`phronia_dispatch`, `phronia_wait`) remain registered for the
  whole profile because dsh's `ToolDefinition` has no per-agent visibility
  predicate. Handlers are inert/structured-error outside a project. Do not
  simulate hiding by late registration: registration is process-wide.
- A session that starts outside a project and later moves into one is
  reclassified on the next `agent/pre-step`; shell calls between turns use the
  previous classification until then. `header.cwd` is creation-time metadata,
  never the live cwd, and never overrides a cached `null`.

## 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| pin names an unknown/wrong-platform adapter | `unsupported`, no silent fallback |
| probe detects a version no adapter matches | `unsupported` |
| probe unavailable, manifest recorded | use recorded adapter, `ok` |
| probe unavailable, no manifest, tracked v2 shard | infer `opencode@v2`, `ok` |
| probe unavailable, no recorded/inferred | fallback v1, `degraded` |
| selected shard artifact missing | throw `run pnpm build:shims` |
| retired shard file user-modified | keep file + warn, keep hash |
| v1 shard present on a v2 host | plugin load fails; `update` is required |

## 5. Good / Base / Bad Cases

- **Good**: a CI runner with no OpenCode binary, a committed v2 shard, and no
  manifest infers `opencode@v2` from the tracked hash; `update --dry-run` is clean.
- **Base**: a v1 project on a v1 machine keeps v1; upgrading the harness to v2
  then running `update` swaps the shard and removes the v1 files.
- **Bad**: `runtimeAdapter()` hard-codes the first shard, so a v2 shim writes a
  v1 handshake; or a blanket directory replace deletes user-modified inline
  plugins.

## 6. Tests Required

- adapter selection precedence: pin, detected, recorded, installed inference,
  fallback (`core/test/platform/adapter.test.ts`, `cli/test/platform/selection.test.ts`).
- capability profile differences (`core/test/platform/capabilities.test.ts`).
- template composition: base appears once, shard paths do not overlap
  (`cli/test/configurators/opencode-adapters.test.ts`).
- reconciliation: unmodified removed, modified kept, idempotent second switch.
- v2 contract replay with `--adapter` (`testing/test/contract.test.ts`).
- dogfood idempotence on a runner without the harness.

## 7. Wrong vs Correct

**Wrong**: silently reusing the v1 shard when the harness reports 2.x.

```ts
const adapter = adaptersFor(platform)[0]; // always v1
```

**Correct**: resolve the generation and make the handshake prove it.

```ts
const adapter = request.platform.adapterId
  ? adapterForRuntime(platform, request.platform.adapterId)
  : adapterForRuntime(platform);
```

**Wrong**: switching shards with `git add -A` / deleting the whole plugin dir.

**Correct**: `reconcileAdapterFiles` with owned paths, tracked hashes, and a
protected-path allowlist.

## Adding a New Generation

1. Add an adapter entry (`harnessRange`, `envelopes`; no `unsupported`).
2. Add a capability override (`behavior`, `toolNames`, `evidence`).
3. Add `adapters/vN/` and a `build-shims.mjs` shard entry.
4. Add owned paths to the configurator.
5. Add a contract fixture and replay it with `--adapter`.
6. Update `docs/platform-matrix.md` and the user-facing upgrade/rollback doc.
7. Test: selection, composition, reconciliation, handshake adapterId, and the
   no-harness CI path.
