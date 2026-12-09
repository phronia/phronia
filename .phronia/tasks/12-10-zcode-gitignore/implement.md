# Implementation Plan

## Preconditions

- PRD/design reviewed.
- `task.py start .phronia/tasks/12-10-zcode-gitignore` run.
- Baseline targeted tests pass:

```bash
pnpm build:cli
pnpm --filter @phronia/cli exec vitest run test/configurators/zcode-plugin.test.ts
```

## Steps

### 1. Add the canonical template

Create `packages/cli/src/templates/zcode/gitignore.ts` with
`ZCODE_GITIGNORE_PATH` and `ZCODE_GITIGNORE` from `design.md` §1.

### 2. Include it in init/update

In `packages/cli/src/configurators/zcode.ts`, import the constants and add the
file to `collectZcodeTemplates()`.

### 3. Repair it in doctor

In `packages/cli/src/configurators/zcode-plugin.ts`, when
`options.writeFiles !== false`:

- write `.zcode/.gitignore` when missing;
- keep an existing identical file untouched;
- keep a different file and push a warning.

Do not add any git command or auto-untracking.

### 4. Tests

- `packages/cli/test/configurators/zcode-plugin.test.ts`
  - creation, idempotence, user-edit preservation;
  - real git staging regression (`git init` → `ensureZcodePlugin` →
    `git add -A` → `git diff --cached --name-only`).
- `packages/cli/test/templates/zcode.test.ts`
  - `collectZcodeTemplates()` includes `.zcode/.gitignore`.

### 5. Verification

```bash
pnpm build:cli
pnpm --filter @phronia/cli exec vitest run test/configurators/zcode-plugin.test.ts
pnpm --filter @phronia/cli exec vitest run test/templates/zcode.test.ts
pnpm typecheck
pnpm lint
pnpm verify
```

Manual smoke in a temp git repo:

```bash
tmp=$(mktemp -d)
git -C "$tmp" init -q
node packages/cli/dist/cli/index.js init -u smoke --zcode --yes 2>/dev/null || true
git -C "$tmp" add -A
git -C "$tmp" diff --cached --name-only | grep -E 'zcode/(config|hooks|plugins)' && echo BAD || echo OK
```

If `init` needs a package manifest, create a minimal `package.json` first.

## Commit and integration (main-checkout task)

This task does not create a worktree. Avoid the previous false-positive
integration:

1. Create `phronia/zcode-gitignore` from main.
2. Set the task branch with `task.py set-branch`.
3. Commit task artifacts + code on the branch.
4. Switch to main and `git merge --ff-only phronia/zcode-gitignore`.
5. Run `phronia task integrate 12-10-zcode-gitignore --mode local --base main --yes --no-verify --json`.
   The task now exists on main, so `integrate` records the current main HEAD as
   landed. The code commit is already part of main via the fast-forward.
6. Record the manual `pnpm verify` result in the task notes.

If a worktree is available and preferred, use it instead; the same commit and
verification rules apply.

## Spec sync

1. Apply the one-sentence `.zcode/.gitignore` note to
   `.phronia/spec/cli/backend/platform-integration.md` after integration.
2. `phronia task spec plan 12-10-zcode-gitignore --json`
3. `phronia task spec commit 12-10-zcode-gitignore --json`
   Use `HUSKY=0` if the service's git commit hits its internal timeout on the
   full pre-commit suite; the code commit already ran the hooks.

## Release

1. `omv event finalize-boundary --provider phronia --boundary zcode-commit --change-type bugfix --task-id zcode-gitignore --json`
2. `pnpm install --lockfile-only`
3. `pnpm build:shims`
4. Create the migration manifest for the new version via stdin JSON:
   `python3 -c '...' | node packages/cli/scripts/create-manifest.js`
5. `pnpm build`
6. Copy `packages/cli/src/templates/_generated/shims/v2/phronia.js` to
   `.opencode/plugins/phronia.js` if the OpenCode dogfood shim changed.
7. `node packages/cli/scripts/release-preflight.js check-versions`
8. Commit the release files as `chore(release): <version>`.
9. Tag `v<version>`, push main + tag, create a published GitHub Release, and
   watch `publish.yml` to success.

Do not run `release.js`; the project's OMV flow owns the version bump.
`check-manifest-continuity` has known pre-existing gaps and is not part of the
publish workflow.

## Rollback

Revert the new template module, the two configurator edits, and the tests. No
migration or stored state is involved.
