# PRD: dsh plugin lifecycle without per-profile flags

## Status

Planning. Follow-up to `12-03-dsh-terminal-dispatch` (2612.3.1).

## Background

`@phronia/dsh` is profile-scoped: every DeepSeek Harness profile that should
get session/workflow context needs its own copy. Today the CLI requires an
explicit `--profile <name>` for every operation:

```bash
phronia dsh install --profile web
phronia dsh install --profile headless
phronia dsh update  --profile web
phronia dsh update  --profile headless
```

A machine with three or four profiles makes both first install and every
upgrade a manual fan-out. The plugin also declares a caret range
(`^2612.2.3`) in the profile manifest, so `dsh plugin update @phronia/dsh`
only moves inside that range; a newer CalVer line is never picked up.

dsh itself stores profiles as `$DSH_HOME/profiles/<name>/package.json`
(default `~/.dsh`), and every profile that has Phronia declares it in its
`dependencies`. That is enough to find the targets without asking the user.

For reference, `dsh-context` does not self-update. Its host half periodically
fetches `registry.npmjs.org/<pkg>/latest` (with an npmmirror fallback, 1 hour
cache, 8 second timeout), compares it with the running version and shows a
"new version available" banner; the actual write is delegated to the official
plugin page / `dsh plugin ... update`. We should follow the same split:
detect cheaply, write through the host CLI.

## Goal

Make profile-wide install/update/check the default:

1. Discover dsh profiles that already declare `@phronia/dsh` and use them when
   no `--profile` is given.
2. Add `--all` for "every profile under `$DSH_HOME/profiles`", so a fresh
   machine can be bootstrapped in one command.
3. Add `phronia dsh check`: read-only comparison of installed plugin version
   per profile against the latest published npm version.
4. Make update actually reach the latest published version, not just the
   manifest's caret range.
5. Keep explicit `--profile` behavior byte-for-byte compatible.

## Users and scenarios

- A developer with `web`, `headless`, and `desktop` profiles runs
  `phronia dsh update` and expects all Phronia-enabled profiles refreshed.
- A developer installing for the first time runs `phronia dsh install --all`
  and gets every existing profile covered.
- A developer wants to know whether an update is needed without writing to any
  profile: `phronia dsh check` (human and `--json`).
- An automation script passes explicit `--profile` flags and must see the same
  commands and exit codes as before.

## Requirements

### R1. Profile discovery

- Resolve dsh home from `DSH_HOME` when set, else `~/.dsh`.
- Read `<home>/profiles/*/package.json`; ignore unreadable/invalid manifests.
- A profile is "Phronia-enabled" when `dependencies`, `devDependencies`, or
  `optionalDependencies` contains `@phronia/dsh`.
- Report the declared spec and, when present, the installed version from
  `<profile>/node_modules/@phronia/dsh/package.json`.

### R2. Default target selection

- `install` / `update` / `uninstall` / `status` / `check` keep repeatable
  `--profile`.
- With no `--profile`:
  - `update`, `uninstall`, `status`, `check` target every Phronia-enabled
    profile.
  - `install` targets every Phronia-enabled profile; when none exists it
    fails with guidance (`--profile` or `--all`), spawning nothing.
- `--all` targets every discovered profile, including ones that do not yet
  declare the plugin (primarily for `install`).
- `--all` and `--profile` together are rejected.
- Discovery happens before any spawn; dry-run prints the resolved profile
  list.

### R3. Update reaches the published latest

- Install's "already present" branch and `update` use
  `dsh plugin --profile <p> update --latest @phronia/dsh` so pnpm rewrites the
  manifest range instead of staying inside `^2612.2.3`.
- Fresh installs keep `add @phronia/dsh`.

### R4. `phronia dsh check` (read-only)

- Never spawns `dsh` and never writes a profile.
- For each target profile: profile name, installed version or `not installed`,
  latest published version, and `current` / `outdated` / `unknown`.
- Latest lookup: `https://registry.npmjs.org/@phronia%2Fdsh/latest`, falling
  back to `https://registry.npmmirror.com/@phronia%2Fdsh/latest`, 8 second
  timeout per attempt, injectable fetcher for tests.
- `--json` emits a stable report.
- Exit code: `0` when no profile is outdated (including network-unknown);
  `1` when at least one profile is outdated.

### R5. Hints and docs

- `phronia update`'s plugin hint (and doctor's absent-plugin line) mention the
  no-flag update form.
- Update `packages/cli/src/templates/dsh/DSH.md`, the English and Chinese
  `docs-site/advanced/migrate-zcode-to-dsh.mdx`, and the platform map mention
  of the install command.

## Non-goals

- No background daemon, timer, or automatic upgrade without a user command.
- No direct `pnpm` invocation from Phronia: dsh stays the only writer.
- No UI banner inside the dsh web/desktop app in this change.

## Acceptance criteria

- On this machine, `phronia dsh update --dry-run` prints `web` and `headless`
  (and any other Phronia-enabled profile) without flags.
- `phronia dsh install --all --dry-run` lists `desktop`, `headless`,
  `phronia-e2e`, `web`.
- `phronia dsh check --json` reports installed `2612.2.3` vs latest
  `2612.3.1` as `outdated` for web/headless and exits 1.
- `phronia dsh update --profile web --dry-run` output is unchanged from today
  except for the `--latest` flag in the printed pnpm command.
- Unit tests cover discovery, default/all/conflict selection, latest-version
  fallback, update command shape, and check exit codes.
- `pnpm --filter @phronia/cli typecheck`, `lint`, and the dsh test file pass.
