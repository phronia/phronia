# Implement: dsh plugin lifecycle without per-profile flags

## Checklist

1. `packages/cli/src/commands/dsh.ts`
   - [x] Add `discoverDshProfiles({ homeDir?, env? })` + `DshProfileInfo`.
   - [x] Add `resolveDshTargets(...)` for default/all/conflict selection.
   - [x] Thread `homeDir` / `env` / `fetcher` through install, update,
         uninstall, status option types (test injection points).
   - [x] Install: resolve targets, fail with guidance when none; use
         `update --latest` on the already-present branch.
   - [x] Update: resolve targets, pass `--latest`.
   - [x] Uninstall: resolve targets.
   - [x] Status: default host profile list from discovery; add per-profile
         installed version.
   - [x] Add `fetchLatestDshPluginVersion`, `collectDshCheckReport`,
         `runDshCheckCommand`.
   - [x] Update `dshPluginUpdateHint` wording to the no-flag command.
2. `packages/cli/src/cli/index.ts`
   - [x] install/update/uninstall/status: add `--all`; drop the implicit
         "at least one --profile" contract from help text.
   - [x] Add `dsh check` with `--profile`, `--all`, `--json`.
3. `packages/cli/src/commands/doctor.ts`
   - [x] Absent-plugin line mentions `phronia dsh install --all` / no-flag
         update.
4. Tests: `packages/cli/test/commands/dsh.test.ts`
   - [x] Discovery: enabled vs unrelated profile, invalid manifest, missing
         version.
   - [x] Default selection for update/check; `--all`; conflict error; install
         with none fails without spawning.
   - [x] `--latest` appears in update args; explicit `--profile` unchanged.
   - [x] Latest lookup: npm ok, npm fail + mirror ok, both fail -> null.
   - [x] Check report: current / outdated / not installed / unknown; exit 1
         only when outdated.
5. Docs
   - [x] `packages/cli/src/templates/dsh/DSH.md`
   - [x] `docs-site/advanced/migrate-zcode-to-dsh.mdx`
   - [x] `docs-site/zh/advanced/migrate-zcode-to-dsh.mdx`
   - [x] `packages/cli/src/templates/common/bundled-skills/phronia-meta/references/platform-files/platform-map.md`
6. Spec
   - [x] Add `.phronia/spec/cli/backend/commands-dsh.md` and index row.

## Validation

```bash
pnpm --filter @phronia/cli typecheck
pnpm --filter @phronia/cli lint
pnpm --filter @phronia/cli test -- test/commands/dsh.test.ts
```

Manual smoke (dry-run only, no profile writes):

```bash
node packages/cli/bin/phronia.js dsh update --dry-run
node packages/cli/bin/phronia.js dsh install --all --dry-run
node packages/cli/bin/phronia.js dsh check --json
```

## Review gates

- No `dsh` spawn when `--dry-run` or the install target set is empty.
- No real `~/.dsh` read in tests (inject `homeDir`).
- Explicit `--profile` output differs only by `--latest` in the printed
  update command.

## Rollback

Revert the commit. No on-disk state is introduced; profiles are only changed
by explicit `dsh plugin` runs.

## Outcome

- CLI: `discoverDshProfiles` / `resolveDshTargets`, `--all` on
  install/update/uninstall/status, `phronia dsh check` (`--json`), update
  spawns `update --latest`.
- Docs: DSH template, migrate guide, multi-platform, platform map, and
  and the spec intent is recorded in this task's `spec-delta.md`.
- Verified: `pnpm --filter @phronia/cli typecheck`, `lint`,
  `test` (121 files / 2224 tests), plus built-CLI smoke:
  `dsh update --dry-run` (headless, phronia-e2e, web),
  `dsh install --all --dry-run` (adds desktop),
  `dsh check` (web/headless outdated vs 2612.3.1, exit 1).
