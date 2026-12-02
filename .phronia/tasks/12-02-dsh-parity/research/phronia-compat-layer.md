# Phronia compatibility layer (the asset we should extend)

Date: 2026-12-02
Scope: how Phronia already models harness generations, runtime handshakes, and
capability gates. This is the layer the dsh work must extend; it is the reason
we do not copy Trellis's flat configurator.

## Adapter identity

`packages/core/src/platform/adapter.ts` defines:

```ts
interface AdapterIdentity {
  platform: PlatformId;
  adapterId: string;          // "<platform>@v<major>"
  harnessVersion: string | null;
  shimVersion: string;
}
```

`DetectionResult` carries `status: detected | unknown | unsupported`, the
version, source (`cli | config-pin | runtime | recorded | none`), confidence,
and a reason. `HarnessAdapter` carries a semver `harnessRange`, `envelopes`
per context event, optional `capabilityOverrides`, `detect()`, and
`handshake()`.

`AdapterState`/`AdapterSelection` expose `ok | degraded | unsupported |
partial | schema-drift` plus a fallback (`prelude | skills | none`).

## Adapter registry

`packages/core/src/platform/registry.ts` builds one adapter per platform, plus
two OpenCode shards:

- `opencode@v1`: `>=1.0.0 <2.0.0`, v1 plugin envelopes.
- `opencode@v2`: `>=2.0.0 <3.0.0`, `session.hook context` and
  `tool.hook execute.before` envelopes.

Selection precedence is config pin > successful probe + semver match >
recorded manifest > inferred installed shard > fallback. A successful probe
always beats a recorded value, so a harness upgrade cannot keep writing the
old shard.

## Capability matrix and generation overrides

`packages/core/src/platform/capabilities.ts`:

- `CAPABILITIES` is the static per-platform matrix: five behaviours, three
  environment bits, `loopControl`, sub-agent dimensions, `hookPolicy`,
  evidence.
- `ADAPTER_CAPABILITY_OVERRIDES` is keyed by adapter id; today only
  `opencode@v2` overrides behaviour, tool names, and evidence.
- `capabilitiesFor(platform, adapterId?)` merges the base profile with the
  generation override. Unknown or absent adapter ids return the historical
  profile.
- `validateCapabilities()` enforces that every `none` mechanism carries a
  reason and that `hookPolicy` is one of `block | inject | unknown`.

This is the natural home for a **runtime overlay** driven by a host plugin
handshake: the static matrix stays fail-closed, and the overlay only upgrades
behaviour when the plugin proves it is loaded and reports which events it
supports.

## Version probing

`packages/core/src/platform/probe.ts` has `PROBE_COMMANDS` for OpenCode,
ZCode, Claude Code, Codex, Cursor, Gemini, Kiro, and Droid. dsh is absent, so
`doctor` reports "no version command for this platform" and `degraded`.

Adding `dsh: { command: "dsh", args: ["--version"] }` is the minimum; the
output parser already accepts prerelease semver.

## Runtime handshake and doctor

`packages/core/src/platform/manifest.ts`:

- `writeHandshake(root, platform, event, adapterId, input)` records the last
  event, adapter id, timestamp, and payload key names (never payload values).
- `readHandshake`, `handshakeAgeMs`, and `refreshAdapterManifest` support
  `phronia doctor` and `phronia platforms --detect`.

`doctor` (`packages/cli/src/commands/doctor.ts`) reports adapter id, harness
version, source, status, reason, fallback, and handshake age. It marks
`schema-drift` when the handshake adapter id differs from the selected
adapter, and warns when `opencode@v2` has no handshake yet.

For dsh, a plugin handshake should be a separate, richer record (plugin
version, context schema version, supported events, resolved capabilities)
because the existing handshake intentionally stores only keys.

## Harness-neutral context core

`packages/core/src/context/`:

- `ContextEvent`: `session-start | user-prompt | pre-tool-use | pre-shell |
  subagent-spawn | session-end`.
- `ContextRequest` carries `platform { id, harnessVersion, adapterId }`,
  `projectRoot`, raw `input`, `env`, `hints` (session id, parent session id,
  adapter id, tool name, agent type, prompt, task ref, cwd, file path), and
  options.
- `ContextResponse` carries session/task resolution, `blocks`, `mutations`
  (`set-prompt`, `prepend-prompt`, `set-env`, `deny`), `effects` (marker,
  env-export, shell-ticket), `envelope`, `degraded`, diagnostics.
- `handleContext` dispatches by event; `renderContext` renders per-harness
  envelopes. There is no dsh envelope yet, but the plugin can consume the
  JSON plan directly.

`phronia context` (`packages/cli/src/commands/context.ts`) is the stable
entrypoint; it reads JSON from stdin, calls `handleContext`, writes the
handshake, and optionally renders an envelope. `phronia hook` currently
supports only ZCode and delegates to `.zcode/hooks/phronia-hook.py`.

## Feature gates

`packages/core/src/platform/features.ts` maps features to capability
requirements:

- `context.sessionStart`
- `context.subagent`
- `context.workflowState`
- `task.branch`
- `task.worktree`
- `task.dispatchAdmission`
- `crossRepo.task`
- `rules.gate`
- `coordinator.mode`

`featureStatus(platform, feature)` returns availability plus a reason. This
is the function the dsh runtime overlay must feed so `doctor` can explain
"requires `@phronia/dsh`" instead of a silent no-op.

## Release plumbing

The monorepo publishes `@phronia/core` and `@phronia/cli` in lockstep:

- `packages/cli/scripts/release.js` and `release-preflight.js` hard-code the
  core/cli pair.
- `.omv/targets.toml` writes versions for core, cli, runtime, and the
  workflow version file.
- Root `build`, `test`, `typecheck`, and `lint` only enumerate core/cli.

Adding `@phronia/dsh` as a third published package therefore requires an
explicit release-plumbing change, not just a new directory. That belongs in
the design as a first-class deliverable so the plugin cannot ship as an
unversioned side artifact.

## Conclusion

Phronia's compatibility layer is already a superset of the Trellis model:
adapter identity, semver ranges, probe, handshake, capability overrides, and
feature gates. The dsh work should add a runtime plugin-evidence overlay to
this layer, not introduce a parallel dsh-specific mechanism.
