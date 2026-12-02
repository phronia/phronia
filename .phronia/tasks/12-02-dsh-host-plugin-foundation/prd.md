# PRD: dsh host plugin foundation

## Goal

Phase 1 of `12-02-dsh-parity`. Add the profile-scoped `@phronia/dsh` Cordis
plugin that supplies automatic session context, per-turn workflow state, shell
identity, and machine-readable capability evidence, with explicit install and
status commands.

## Dependencies

Requires `12-02-dsh-native-subagent-baseline` (Phase 0).

## Scope

- New publishable package `packages/dsh-plugin` (`@phronia/dsh`).
- Context bridge to the project's `phronia context` CLI.
- `agent/pre-step` session-start/user-prompt injection and dedupe.
- `shellEnv.register` for `DSH_PHRONIA_CONTEXT_ID`.
- Plugin handshake evidence and core runtime capability overlay.
- `doctor` plugin reporting and `phronia dsh install/status`.
- ADR and docs.

## Requirements

- The plugin is ESM, has zero runtime dependencies, declares optional
  `@deepseek-ai/*` peers, and ships `cordis.patch.yml`.
- The plugin resolves the project root from the agent working directory and
  calls the project's `phronia context --json` through `execFile` with a
  scrubbed environment and bounded timeout.
- The plugin reuses `ContextRequest`/`ContextResponse` v1; it does not define
  a parallel schema.
- Blocks are rendered as `<system-reminder>` messages with a digest; unchanged
  state is not re-injected.
- `sessionProjections` is used when available; absence degrades to per-turn
  digest without failing plugin load.
- `shellEnv` emits a sanitized `DSH_PHRONIA_CONTEXT_ID` from the native
  session id.
- The plugin writes `.phronia/.runtime/harness/dsh.plugin.json` with plugin
  version, API version, context schema version, supported events,
  capabilities, and harness version. No prompt/task text.
- Core exposes a typed evidence reader and a `resolveCapabilities` overlay.
  `featureStatus` accepts evidence and returns reasons.
- `doctor` reports plugin presence/absence, evidence age, schema drift, and
  per-feature availability.
- `phronia dsh install --profile <name>` is explicit, idempotent, supports
  `--dry-run`, and never runs from `init` without `--with-dsh-plugin`.
- `phronia dsh status` reports plugin/handshake/adapter state.

## Acceptance criteria

- [ ] With plugin evidence, `context.sessionStart`,
      `context.workflowState`, and `shellIdentity` are available; without it,
      all three are unavailable with a reason naming the install command.
- [ ] Session-start injection lands once; unchanged turns are skipped;
      compaction re-injects.
- [ ] The handshake is written only inside an existing `.phronia` root.
- [ ] Manual or stale handshakes are detected; schema/adaptor mismatch is
      `schema-drift`, not silently accepted.
- [ ] `init` writes no profile; `phronia dsh install` is idempotent.
- [ ] Plugin unit tests use a fake Cordis context and cover degrade paths.
- [ ] `pnpm --filter @phronia/dsh test` and core/CLI tests pass.

## Out of scope

- Sub-agent dispatch context and admission.
- `phronia_wait`.
- Host commands beyond install/status.
- Release lockstep and e2e matrix (Phase 3).

## Reference

Parent design sections 4-5, 6.1, 6.3, 6.5, 7-12, 15-17. Parent execution plan
Phase 1.
