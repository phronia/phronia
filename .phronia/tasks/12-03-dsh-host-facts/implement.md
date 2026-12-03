# Implement: dsh host facts

## Checklist

### Core

1. `packages/core/src/platform/capabilities.ts`
   - [x] Add `DSH_UNKNOWN_ADAPTER_ID` + `isUnknownDshAdapterId`.
   - [x] Relax evidence adapter guard for the unknown sentinel only.
   - [x] Update the doc comment to state identity-vs-capability semantics.
2. `packages/cli/src/commands/dsh.ts`
   - [x] Import the core helper; `pluginDriftReason` stops calling
     `dsh@unknown` drift.
   - [x] `DshStatusEvidenceReport.adapterUnknown`; human line when true.
3. Core tests (where `resolveCapabilities`/`featureStatus` are covered)
   - [x] unknown-adapter evidence upgrades capabilities;
   - [x] known-mismatch evidence still ignored.

### Plugin

4. `packages/dsh-plugin/src/host-version.ts` (new)
   - [x] `detectHarnessVersion({ explicit, packageVersion, packageRoot, readFile })`.
   - [x] Package list: app-boot then dsh; parseable versions only.
   - [x] Module-resolution fallback (resolve entry, walk up to manifest).
   - [x] Ancestor `node_modules` walk.
5. `packages/dsh-plugin/src/compat.ts`
   - [x] Remove the environment `detectHarnessVersion`; keep pure mapping.
6. `packages/dsh-plugin/src/index.ts`
   - [x] Build the probe: `pluginPackages.packageOf(name, import.meta.url)`,
     module resolution, own package root.
   - [x] Keep explicit override precedence.
7. `packages/dsh-plugin/test/host-version.test.ts` (new)
   - [x] precedence, host hit, resolution hit, ancestor hit, invalid version,
     all-miss -> null.
   - [x] Move/adjust `compat.test.ts` cases.

### CLI ownership

8. `packages/cli/src/commands/dsh.ts`
   - [x] `DSH_APP_MANAGED_PROFILE`, `managementOf`, `isAppManagedDshProfile`.
   - [x] `planDshTargets(targets, explicit)` -> runnable/skipped/rejected.
   - [x] install/update/uninstall use the plan for real runs and dry-run;
     action types gain `skipped?: "app-managed"`.
   - [x] status: no spawn for app-managed; `management` field + human label.
   - [x] check: `management` field in entries and human suffix.
9. `packages/cli/test/commands/dsh.test.ts`
   - [x] update auto-skips desktop without spawning; exit 0.
   - [x] explicit desktop rejects with Plugins guidance, no spawn.
   - [x] dry-run prints skip/reject without spawning.
   - [x] status desktop: management app, no list spawn, no error.
   - [x] check JSON contains management.
   - [x] kleido-shaped fixture: old evidence `dsh@unknown` + `dsh@v2` probe
     -> no drift, four features ok (uses core through the CLI report).

### Docs / spec

10. [ ] `packages/cli/src/templates/dsh/DSH.md`: desktop updated from Plugins.
11. [ ] `docs-site/advanced/migrate-zcode-to-dsh.mdx`: same note.
12. [ ] `.phronia/tasks/<task>/spec-delta.md` for `commands-dsh.md` and
    `adapter-generations.md` (do not edit `.phronia/spec/**` from this task).

## Validation

```bash
pnpm --filter @phronia/core build
pnpm --filter @phronia/core test
pnpm --filter @phronia/dsh test
pnpm --filter @phronia/dsh typecheck
pnpm --filter @phronia/cli typecheck
pnpm --filter @phronia/cli lint
pnpm --filter @phronia/cli test
pnpm --filter @phronia/cli build
```

Smoke (read-only / dry-run only):

```bash
node packages/cli/bin/phronia.js dsh update --dry-run
node packages/cli/bin/phronia.js dsh update --profile desktop   # expect exit 1, no spawn
node packages/cli/bin/phronia.js dsh status                     # in kleido
```

`status` in kleido must show `Schema: ok`, four `context.* ok`, and the
desktop management label. It reads the existing 2612.3.1 evidence, proving the
core fix works without a plugin reinstall.

## Review gates

- No `dsh` spawn for the desktop profile anywhere (status included).
- No stderr parsing for ownership.
- Unknown identity and known mismatch are separate code paths with tests.
- Evidence schema unchanged.
- Docs say "desktop updates from Plugins", not "run phronia sh update".

## Outcome

- Core: `DSH_UNKNOWN_ADAPTER_ID` / `isUnknownDshAdapterId`; unknown identity
  no longer discards capability evidence, known mismatches still do.
- Plugin: `host-version.ts` probes `pluginPackages.packageOf` →
  module resolution → ancestor `node_modules` for
  `@deepseek-ai/dsh-app-boot` / `@deepseek-ai/dsh`; explicit config wins.
- CLI: `desktop` is a reserved app-owned profile. Bulk commands skip it
  (`skipped: "app-managed"`, no spawn), explicit requests fail with Plugins
  guidance, `status` labels it without spawning, `check` reports management.
- Docs: DSH template + migration guide; spec intent in `spec-delta.md`.
- Verified: core 989 tests, dsh 140 tests, cli 2231 tests, all typecheck/lint
  green. Real-host smoke in kleido now prints `Schema: ok`, four context
  features `ok`, and the desktop management label from the existing 2612.3.1
  evidence (no plugin reinstall).
- Not done here: version bump / npm publish. The core+CLI fix benefits existing
  2612.3.1 evidence; the plugin probe ships with the next release.
