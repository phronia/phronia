# `phronia dsh` Command

Profile-scoped lifecycle for the `@phronia/dsh` host plugin. Phronia never
writes a dsh profile itself: every install/update/uninstall is a
`dsh plugin --profile <name> <verb>` spawn. A DeepSeek Harness machine has one
directory per profile under `$DSH_HOME/profiles` (default `~/.dsh`), so the CLI
reads those manifests to decide which profiles a command covers.

---

## User-facing contract

```text
phronia dsh install   [--profile <name> ...] [--all] [--dry-run] [--force]
phronia dsh update    [--profile <name> ...] [--all] [--dry-run]
phronia dsh uninstall [--profile <name> ...] [--all] [--dry-run]
phronia dsh status    [--profile <name> ...] [--all] [--json] [--no-probe]
phronia dsh check     [--profile <name> ...] [--all] [--json]
```

### Profile discovery

- Home: `$DSH_HOME` when set and non-empty (resolved against cwd), else
  `<os.homedir()>/.dsh`.
- Profiles: directory entries under `<home>/profiles` with a readable
  `package.json`. Invalid/missing manifests are skipped, never fatal; a
  missing profiles directory returns an empty list.
- A profile is **Phronia-enabled** when `dependencies`, `devDependencies`, or
  `optionalDependencies` has an own `@phronia/dsh` key.
- `installedVersion` comes from
  `<profile>/node_modules/@phronia/dsh/package.json`; absent or invalid is
  `null`, not an error.

### Target selection

| flags | targets |
| --- | --- |
| `--profile a --profile b` | exactly those names, passed through to dsh |
| `--all` | every discovered profile |
| neither | every Phronia-enabled profile |
| `--profile` + `--all` | error, nothing spawned |

- `install` / `update` / `uninstall` with an empty resolved set (no
  Phronia-enabled profile) print an error naming `--profile` and `--all` and
  exit 1 without spawning dsh.
- `status` / `check` treat an empty resolved set as valid: they print the
  report (empty `host` / `profiles`) and exit 0.
- `--dry-run` resolves targets first and prints one `would run:` line each;
  it does not probe `dsh` or write anything.

- `desktop` is reserved by dsh for the Electron application: its launcher
  refuses every `--profile desktop` invocation by name. Ownership is a name
  contract (`DSH_APP_MANAGED_PROFILE`), never parsed from dsh output.
- A shared target plan splits the resolved names into:
  - `runnable` — CLI-owned profiles;
  - `skipped` — auto-discovered app-managed profiles: action recorded
    `ok: true, skipped: "app-managed"`, one notice line, no `dsh` spawn, and
    the command does not fail because of it;
  - `rejected` — explicitly requested app-managed profiles: action
    `ok: false`, error points at the desktop Plugins page, exit 1, no spawn.
- `--dry-run` uses the same plan and prints `would skip:` or the guidance
  error without probing `dsh`.
- `status` never spawns `dsh plugin list` for an app-managed profile; it reads
  the manifest and reports `management: "app"` with the installed version.
- `check` reports `management: "app" | "cli"` per entry (read-only); an
  app-managed profile's update must happen in the app.

### Spawn shapes

- Fresh install: `dsh plugin --profile <p> add @phronia/dsh`
- Already present (install) or `update`:
  `dsh plugin --profile <p> update --latest @phronia/dsh`
- Uninstall: `dsh plugin --profile <p> remove @phronia/dsh`

`--latest` is pnpm's "ignore the manifest range" switch. Without it the
profile's `^2612.2.3` caret range can never resolve a `2613.x` CalVer bump.

After a successful action the CLI verifies `dsh plugin --profile <p> list`
when that verb was usable *before* the action (older dsh builds without
`list` skip verification). Binary lookup honors `DSH_BIN`.

### `check`

Read-only: no `dsh` spawn, no profile write, no state file.

- `fetchLatestDshPluginVersion` tries
  `https://registry.npmjs.org/@phronia%2Fdsh/latest`, then
  `https://registry.npmmirror.com/@phronia%2Fdsh/latest`. Each attempt uses
  `AbortSignal.timeout(8000)`, requires `response.ok`, and reads a non-empty
  string `version`. Both failing returns `null`.
- Entry status: `not-installed` (no installed copy), `unknown` (registry
  unavailable), `outdated` (`compareVersions(latest, installed) > 0`), else
  `current`.
- Exit code: 1 when at least one entry is `outdated`, otherwise 0 —
  `unknown` and `not-installed` are not failures.
- `--json` shape:
  `{ dshHome, latestVersion, profiles: [{ profile, installedVersion, latestVersion, status }] }`.

## Failure behavior

- `dsh --version` probe failure (`error` from spawn): `Error: dsh is not
  available (...)`, exit 1, no profile action.
- A failing profile action records `{profile, action, ok:false, error}` and
  continues with the remaining profiles; the command exits 1 if any failed.
- `status`/`check` never fail on discovery errors; they degrade to empty or
  `unknown`.
- App-managed auto skip is not a failure; only an explicit request for that
  profile is rejected.

## Test requirements

`test/commands/dsh.test.ts`:

- discovery: declared vs unrelated profile, spec + installed version, invalid
  manifest skipped, `DSH_HOME` override, missing home -> `[]`;
- selection: no-flag defaults, `--all`, `--profile` + `--all` conflict,
  install with no enabled profile fails without spawning;
- update spawn includes `--latest`; explicit `--profile` still verifies the
  host list afterwards;
- registry lookup: npm hit, npm throw -> mirror hit, both fail -> `null`;
- check: `outdated` / `current` / `not-installed` / `unknown`, exit codes and
  `--json` shape.

Tests must inject `homeDir` (and a `fetcher` for `check`); never read the
developer's real `~/.dsh` or hit the network.
