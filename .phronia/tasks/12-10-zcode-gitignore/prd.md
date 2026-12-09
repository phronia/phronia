# PRD: Generate `.zcode/.gitignore` for machine-local ZCode files

## Status

Planning. Created with `--no-start`; implementation begins after this PRD and
`design.md` are reviewed.

## Background

`phronia init --zcode` writes three machine-local surfaces into a project:

- `.zcode/config.json` — `plugins.dirs` is an absolute path for this checkout;
- `.zcode/hooks/` — Python shims generated per checkout and CLI version;
- `.zcode/plugins/phronia/` — the inline plugin, regenerated per checkout.

The Phronia repository itself ignores these through a hand-written
`.zcode/.gitignore` added in `3099ae27 chore(omv): sync Phronia integration
guidance and ignore machine-local ZCode files`. That file was a dogfood fix: it
was never added to `collectZcodeTemplates` or `ensureZcodePlugin`. As a result,
`phronia init --zcode` in any other project stages `config.json`, `hooks/`, and
`plugins/`, and a normal `git add -A` commits one machine's absolute path.

This is a leftover product gap, not a project configuration mistake.

## Goal

Make `phronia init`, `phronia update`, and `phronia doctor --platform zcode`
write `.zcode/.gitignore` so a normal `git add` can never stage the three
machine-local surfaces. Keep the ignore content in one place and add a
regression test that proves the staging behavior.

## Requirements

### R1. One source of truth

- Add `ZCODE_GITIGNORE_PATH` and `ZCODE_GITIGNORE` (the exact content currently
  used by the Phronia repository) in the ZCode templates.
- The content must list `config.json`, `hooks/`, and `plugins/` and explain why
  they are per-checkout.

### R2. init/update manage the file

- `collectZcodeTemplates()` includes `.zcode/.gitignore`, so `phronia init` and
  `phronia update` write it and can report a user-modified copy through the
  existing template diff flow.

### R3. doctor repairs a missing file

- `ensureZcodePlugin()` writes `.zcode/.gitignore` when it is missing.
- If the file exists with different content, keep the user's file and add a
  warning; never overwrite a user edit.
- `ensureZcodePlugin()` remains idempotent.

### R4. Regression coverage

- A test creates a temporary git repository, runs `ensureZcodePlugin()`, runs
  `git add -A`, and asserts:
  - `.zcode/.gitignore` is staged;
  - `.zcode/config.json`, `.zcode/hooks/**`, and `.zcode/plugins/**` are not
    staged.
- Add a configurator test that `collectZcodeTemplates()` contains the ignore
  file with the expected entries.
- Add idempotence and user-edit-preservation tests for `ensureZcodePlugin()`.

### R5. No auto-untracking

The fix does not run `git rm --cached` on a project that already tracks the
machine-local files. It only prevents future staging and documents the manual
cleanup in the task notes. Auto-untracking would be a destructive git action.

### R6. Release

- Follow the project's OMV commit boundary and release flow after the fix
  lands, with `change_type=bugfix`.

## Acceptance Criteria

- [ ] A fresh `ensureZcodePlugin()` creates `.zcode/.gitignore`.
- [ ] `git add -A` in that repo stages `.zcode/.gitignore` and no machine-local
  ZCode files.
- [ ] `collectZcodeTemplates()` includes `.zcode/.gitignore`.
- [ ] A user-modified `.zcode/.gitignore` is preserved and reported.
- [ ] `pnpm verify` passes.
- [ ] The fix is released through the normal OMV + GitHub Release path.

## Non-goals

- Changing the existing ZCode ignore policy (agents/commands/skills stay
  shared and tracked).
- Auto-removing already-tracked machine-local files.
- Rebranding or changing `.zcode` plugin support.

## References

- `docs/adr/0015-zcode-project-plugin.md`
- `packages/cli/src/configurators/zcode.ts`
- `packages/cli/src/configurators/zcode-plugin.ts`
- `packages/cli/src/templates/zcode/plugin.ts`
- `.zcode/.gitignore` (the dogfood content to move into the CLI)
