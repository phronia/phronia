# DSH 0.4 host compatibility implementation plan

## Ordered checklist

- [x] Add and test the DSH 0.4 compatibility rows in
  `packages/dsh-plugin/src/compat.ts` (v3 range, background support, command
  envelope helper, prerelease-aware shard selection).
- [x] Add the matching `dsh@v3` registration and capabilities in
  `packages/core/src/platform/{registry,capabilities}.ts`.
- [x] Add live working-directory resolution through the optional host service
  and use it in pre-step, dispatch, native admission, commands, shell env, and
  wait without changing old fallbacks.
- [x] Adapt v3 command input (`rawInput`) and output (`CommandResult`) while
  preserving textual command results on v1/v2.
- [x] Use `agent.session.deriveMessages()` for marker visibility with legacy
  projection fallbacks.
- [x] Update matrix, lockstep, package, core, doctor, template, and contract
  fixture tests/docs for v3.
- [x] Run package build, unit tests, typecheck, lint, and relevant CLI/core
  tests. Run installed-host verification with the available real DSH binary;
  record any unavailable runtime capability explicitly.
- [x] Review `git diff`, run `omv sync --check --json`, and report results.

## Verification commands

```sh
pnpm --filter @phronia/dsh build
pnpm --filter @phronia/dsh test
pnpm --filter @phronia/dsh typecheck
pnpm --filter @phronia/dsh lint
pnpm --filter @mindfoldhq/trellis-core test -- --runInBand
pnpm --filter @phronia/cli test -- --run
pnpm typecheck
DSH_E2E=1 pnpm --filter @phronia/dsh test:e2e
omv sync --check --json
```

The exact Vitest selector syntax is adjusted to the workspace version; the
required result is that the touched core/CLI suites and plugin package pass.

## Review gates

1. `dsh@v3` is selected only for 0.4.0-rc.2 and later 0.4 releases; 0.3,
   0.4.0-alpha/rc.1, and 0.5+ fail closed.
2. Plugin engines equals the union of core DSH ranges over representative
   prerelease and release versions.
3. No host source under the installed app is modified; no new runtime deps.
4. Real-host evidence is distinguished from fake-host unit coverage.

## Completion evidence

- Plugin: build, typecheck, lint, and 159 tests passed.
- Core: build, typecheck, lint, 58 targeted platform tests, and the full
  996-test suite passed (1 skipped).
- CLI: build, typecheck, lint, and 67 isolated lockstep/matrix/doctor/DSH
  command tests passed.
- Contract replay: 17 tests passed, including all four `dsh@v3` fixtures.
- Real host: the installed 0.4.0-rc.2 launcher accepted the built profile
  plugin and wrote `.phronia/.runtime/harness/dsh.plugin.json` with adapter
  `dsh@v3` and every registered surface. The gated model-driven E2E then
  stopped before a model reply with `MISSING_CREDENTIAL` for
  `deepseek-official` (`DEEPSEEK_API_KEY` unavailable), so the four model
  scenarios were not claimed as passed.
- OMV sync check: 6 targets ok, 0 drift.
