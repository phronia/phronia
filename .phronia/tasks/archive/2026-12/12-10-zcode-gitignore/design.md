# Design: Generate `.zcode/.gitignore` for machine-local ZCode files

## Architecture

| Layer | Responsibility | File |
| --- | --- | --- |
| ZCode templates | Own the canonical ignore path/content | `packages/cli/src/templates/zcode/gitignore.ts` (new) |
| Configurator | Include the file in the init/update template set | `packages/cli/src/configurators/zcode.ts` |
| Plugin installer | Repair a missing file for `doctor`; never overwrite a user edit | `packages/cli/src/configurators/zcode-plugin.ts` |
| Tests | Prove init/update output and real git staging behavior | `packages/cli/test/configurators/zcode-plugin.test.ts`, `packages/cli/test/templates/zcode.test.ts` |

The ignore rule is a ZCode platform asset, not part of the plugin manifest. Put
it in its own template module so `collectZcodeTemplates()` and
`ensureZcodePlugin()` share one string.

## 1. Canonical template

New file `packages/cli/src/templates/zcode/gitignore.ts`:

```ts
export const ZCODE_GITIGNORE_PATH = ".zcode/.gitignore";

export const ZCODE_GITIGNORE = `# ZCode requires an absolute, machine-local plugin path in config.json.
# These files are generated per checkout by \`phronia init\` / \`phronia update\`;
# do not commit one machine's registration to the repository.
config.json
hooks/
plugins/
`;
```

This is the exact content already used by the Phronia repository's dogfood
`.zcode/.gitignore`.

## 2. init/update

`collectZcodeTemplates()` adds:

```ts
files.set(ZCODE_GITIGNORE_PATH, ZCODE_GITIGNORE);
```

Because the file is part of the normal template set, `phronia init` writes it
and `phronia update` diffs it like any other Phronia-owned file. A user edit is
reported through the existing conflict flow; the file is small and easy to
review.

## 3. doctor repair

`ensureZcodePlugin()` already writes the plugin, hook shims, and
`.zcode/config.json`. Add the ignore file only when `options.writeFiles !==
false` (init/doctor, not update's template-diff path):

- missing → write it atomically and mark `changed`;
- identical → no change;
- different → keep the user's file and push a warning such as
  `.zcode/.gitignore differs from the Phronia template; keeping the existing file`.

Do not run `git rm --cached` automatically. Auto-untracking is a destructive
git action outside `doctor`'s file-repair scope. The README/task notes tell the
user how to clean an already-tracked checkout.

## 4. Tests

### Configurator/template

- `collectZcodeTemplates()` contains `.zcode/.gitignore` with
  `ZCODE_GITIGNORE`.
- `ensureZcodePlugin()` creates the file with the canonical content.
- A second run is idempotent.
- A user-modified file is preserved and produces a warning.

### Real git staging regression

In a temporary directory:

1. `git init`, set `user.name` / `user.email`.
2. `ensureZcodePlugin(root)`.
3. `git add -A`.
4. `git diff --cached --name-only`.

Assert:

- `.zcode/.gitignore` is staged;
- no path under `.zcode/hooks/` is staged;
- no path under `.zcode/plugins/` is staged;
- `.zcode/config.json` is not staged.

This test fails on the current implementation because the ignore file does not
exist, and passes once `ensureZcodePlugin()` writes it.

## 5. Spec delta

After integration, add one sentence to the ZCode section of
`.phronia/spec/cli/backend/platform-integration.md`:

> `phronia init` / `phronia update` / `phronia doctor` also write
> `.zcode/.gitignore`, so `.zcode/config.json`, `.zcode/hooks/`, and
> `.zcode/plugins/` stay per-checkout and machine-local.

## 6. Release

- Change type: `bugfix` (the release fixes a product surface that was only
  dogfooded).
- Use the normal OMV commit boundary, build, migration manifest, tag, GitHub
  Release, and publish workflow.
- No breaking change and no migration.

## Risks

- **Tracked files in existing repos.** The fix does not untrack them; a project
  that already committed `config.json` keeps it tracked until the user runs
  `git rm --cached`. The test only covers the fresh-checkout behavior, which is
  the reported failure.
- **User edits the ignore file.** Preserved with a warning; `update` still
  reports the template diff. No silent overwrite.
- **Hash tracking.** If the template writer excludes `.gitignore` from hashes,
  `update` still writes a missing file; the real staging regression test is the
  contract, not hash presence.

## Rollback

Revert the new template module, the two configurator edits, and the tests. No
project state or migration depends on them.
