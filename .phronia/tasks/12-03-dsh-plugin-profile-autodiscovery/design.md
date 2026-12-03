# Design: dsh plugin lifecycle without per-profile flags

## Boundaries

All work stays in `packages/cli/src/commands/dsh.ts` plus its CLI wiring in
`packages/cli/src/cli/index.ts`. The dsh host remains the only writer of a
profile: Phronia only shells out to `dsh plugin ...`.

No new dependency. Profile discovery uses `node:fs`; the registry probe uses
global `fetch` (Node >= 18.17, already required by the CLI) with an injectable
fetcher so tests stay offline.

## Data flow

```
--profile list ─┐
--all ──────────┼─> resolveTargets(purpose) ─> string[] profiles
(none) ─────────┘         │
                          └─ discoverDshProfiles(homeDir)
                               reads $DSH_HOME/profiles/*/package.json
                               returns { profile, dir, spec, installedVersion }

install/update/uninstall -> dsh plugin --profile <p> <verb> [--latest] @phronia/dsh
check                    -> installedVersion vs fetchLatestDshPluginVersion()
```

## Selection contract

`resolveTargets(purpose, { profiles, all })`:

| purpose | explicit `--profile` | `--all` | neither |
| --- | --- | --- | --- |
| install / update / uninstall | use them verbatim | every discovered profile | every Phronia-enabled profile |
| install with empty result | — | — | error: pass `--profile` or `--all` |
| status / check | use them verbatim | every discovered profile | every Phronia-enabled profile |

`--profile` + `--all` is an error. An unknown explicit profile is still passed
through to dsh: dsh initializes missing profiles on first `add`, and `status`
already reports "not installed" rather than failing.

## Discovery contract

- home: `DSH_HOME` (trimmed, non-empty) else `<os.homedir()>/.dsh`.
- list `<home>/profiles` with `readdirSync(..., { withFileTypes: true })`;
  keep directories only.
- manifest: `<profile>/package.json`; skip on missing/invalid JSON.
- enabled when any of `dependencies` / `devDependencies` /
  `optionalDependencies` has an own `@phronia/dsh` key.
- installed version: `<profile>/node_modules/@phronia/dsh/package.json`
  `.version`, `null` when absent or invalid.
- discovery never throws; a missing profiles dir returns `[]`.

## Registry contract

`fetchLatestDshPluginVersion(fetcher = fetch)`:

1. `https://registry.npmjs.org/@phronia%2Fdsh/latest`
2. `https://registry.npmmirror.com/@phronia%2Fdsh/latest`

Each attempt: `AbortSignal.timeout(8000)`, `accept: application/json`,
`response.ok` required, `.version` must be a non-empty string. Return `null`
after both fail. No cache: `phronia dsh` is a one-shot CLI process.

Comparison uses the existing `compareVersions` util (prerelease aware).

## Command shape

- Install, already present: `plugin --profile <p> update --latest @phronia/dsh`
- Update: same as above for every target.
- Fresh install: `plugin --profile <p> add @phronia/dsh`
- Uninstall: unchanged.
- Check: no spawn.

`update --latest` is pnpm's "ignore the manifest range" switch. Without it,
`^2612.2.3` can never resolve `2613.x`.

## Tradeoffs

- **Auto-discovery can touch a profile the user forgot about.** That is the
  point (update all), and it is bounded to profiles that already declare
  Phronia; `--all` is still explicit for first install.
- **`--latest` rewrites the manifest range.** Desired: CalVer majors are the
  release line. A user who deliberately pinned an exact version and wants to
  stay there must use an explicit `dsh plugin` command; the Phronia update
  command means "current".
- **Check does network I/O.** It is a dedicated command, capped at two 8s
  attempts, and failure degrades to `unknown` instead of a non-zero exit.
- **No plugin-side banner.** The dsh plugin has no stable client UI surface in
  this repo; CLI check plus the existing `phronia update` evidence hint cover
  detection without coupling to host internals.

## Compatibility / rollout

- Explicit `--profile` paths keep the same spawn and exit-code behavior; only
  the update verb gains `--latest`.
- New flags/subcommand are additive; no manifest or evidence schema change.
- Tests inject `homeDir` / `fetcher`, so CI never reads the developer's real
  `~/.dsh`.
