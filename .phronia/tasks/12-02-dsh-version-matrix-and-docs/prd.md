# PRD: dsh version matrix and docs

## Goal

Phase 3 of `12-02-dsh-parity`. Harden the dsh integration across supported
host versions, make `@phronia/dsh` a lockstep published package, prove the
migration path, and leave the docs/spec/matrix consistent with the code.

## Dependencies

Requires Phase 0, Phase 1, and Phase 2.

## Scope

- dsh adapter version matrix and contract fixtures.
- Release/publish plumbing for three packages.
- Gated e2e across at least two dsh host versions.
- Docs, spec, ADR, generated matrix, and ZCode-to-dsh migration guide.
- Final cross-child integration review.

## Requirements

- `dsh@v1` and `dsh@v2` are exercised by fixtures; unknown versions are
  `unsupported`; plugin `engines.dsh` matches adapter ranges.
- `release-preflight.js` checks core = cli = dsh plugin, and the publish plan
  includes `@phronia/dsh`.
- CI publishes all three packages from one tag with the same dist-tag.
- `DSH_E2E=1` runs a scripted session on a 0.1.x and a 0.2.x host.
- `platform-integration.md`, `adapter-generations.md`, `release-process.md`,
  `platform-map.md`, `docs/platform-matrix.md`, and the docs-site page agree.
- The migration guide covers keep-both, install per profile, verify with
  doctor, remove ZCode, and rollback by uninstalling the plugin.
- No TODO/FIXME remains without a linked task.

## Acceptance criteria

- [ ] Adapter/plugin version mismatch is `schema-drift` or `unsupported`, not
      a silent fallback.
- [ ] `pnpm verify`, `pnpm test:contract`, `pnpm test:parity`, and
      `pnpm test:idempotence` pass.
- [ ] Release preflight passes for all three packages.
- [ ] E2E covers background and foreground dispatch paths.
- [ ] Docs and generated matrix match the implementation.
- [ ] The migration runbook is executed on a clean project and rolled back.
- [ ] All parent acceptance criteria are checked.

## Out of scope

- Coordinator mode.
- Unverified dsh versions.
- A web settings panel.

## Reference

Parent design sections 7-16 and parent execution plan Phase 3.
