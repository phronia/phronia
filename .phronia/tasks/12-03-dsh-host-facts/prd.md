# PRD: dsh host facts — real harness version and app-managed profiles

## Status

Planning. Follow-up to `12-03-dsh-plugin-profile-autodiscovery` (2612.3.1).
Triggered by a real desktop run: the plugin injects context correctly, but
`phronia dsh status` reports schema drift, marks four context features
unavailable, and the new auto-discovery tries to write the Electron-owned
`desktop` profile.

## Background

Two host facts are guessed instead of read:

1. **Harness version.** The plugin's `detectHarnessVersion` only accepts an
   explicit config override (`packages/dsh-plugin/src/compat.ts:112`). The
   desktop host sets no such override, so evidence records `harnessVersion:
   null`, `adapterId: "dsh@unknown"`. The CLI probes `dsh --version` and
   selects `dsh@v2`; `resolveCapabilities` then discards the whole evidence
   document because the adapter ids differ
   (`packages/core/src/platform/capabilities.ts:646`). Result: `Schema: drift`
   and `context.* unavailable ... run phronia dsh install`, although the
   plugin's events prove those capabilities. Reinstalling cannot help.
   The desktop app actually runs `@deepseek-ai/dsh-app-boot` 0.2.3-alpha.2,
   and dsh's own `getDshRuntimeVersion()` reads exactly that package's
   manifest; the value is discoverable at runtime.
2. **Profile ownership.** dsh hard-codes `desktop` as Electron-owned
   (`apps/cli/src/args.ts`: `rejectElectronProfile` matches the name, not a
   marker or error text). The new discovery treats it like any other profile,
   so `phronia dsh update` would spawn a command dsh always refuses, and
   `status` prints "list unavailable (managed exclusively ...)".

## Goal

Make host identity and profile ownership first-class, read from the host or
its documented contract, never inferred from an error string:

1. Plugin records the real harness version when the host can resolve
   `@deepseek-ai/dsh-app-boot` / `@deepseek-ai/dsh`; keeps `dsh@unknown` only
   when genuinely undetectable.
2. Core treats `dsh@unknown` as "no identity claim", not "wrong adapter":
   capability evidence still applies when platform and context schema match;
   a *known different* adapter still fails closed.
3. CLI models the reserved `desktop` profile as app-managed: write commands
   skip it (explicit requests fail with guidance), read-only commands label it.
4. Old plugin evidence (`dsh@unknown`, already on disk) becomes correctly
   interpreted after the core/CLI update — no reinstall required for the
   status fix.

## Users and scenarios

- A desktop user runs `phronia dsh status` in an initialized project and sees
  `Schema: ok`, real feature availability, and `desktop` labeled as managed by
  the app.
- A user runs `phronia dsh update` with four profiles; `desktop` is skipped
  with "update it from the desktop Plugins page" and the command still exits
  0 for the CLI-owned profiles.
- A user explicitly runs `phronia dsh update --profile desktop`; the command
  fails with guidance instead of a raw dsh refusal.
- A plugin running on a future/unknown DSH records its best version; if none
  can be resolved, its observed events are still usable and the status shows
  identity as unknown, not drift.

## Requirements

### R1. Plugin: harness version detection

- New `packages/dsh-plugin/src/host-version.ts` owns environment probing;
  `compat.ts` keeps only pure version parsing/mapping.
- Precedence: explicit `config.harnessVersion` → host `pluginPackages` service
  (`packageOf("@deepseek-ai/dsh-app-boot", import.meta.url)`, then
  `@deepseek-ai/dsh`) → module resolution of the same packages → ancestor
  `node_modules` walk from the plugin package root → `null`.
- Accept only versions that `parseDshVersion` accepts. The first parseable
  value wins.
- `adapterIdForHarnessVersion` stays the single mapper; out-of-range versions
  record the real version but still yield `dsh@unknown` identity.
- Probes are injectable (package-version callback, package root, file reader)
  so tests never depend on the host installation.

### R2. Core: evidence identity vs capability facts

- Export `DSH_UNKNOWN_ADAPTER_ID = "dsh@unknown"` and
  `isUnknownDshAdapterId()` from core platform code.
- `resolveCapabilities` applies evidence when `evidence.adapterId` equals the
  selected adapter **or** is the unknown sentinel; a known different adapter
  (e.g. `dsh@v1` under `dsh@v2`) is still ignored.
- Rationale documented in code: events are runtime facts; the adapter id is a
  generation claim. Absence of a claim must not erase observed registration,
  while a contradicting claim must.
- Existing platform/context-schema gates remain unchanged.

### R3. CLI: app-managed profile

- Export `DSH_APP_MANAGED_PROFILE = "desktop"` and
  `isAppManagedDshProfile(name)` (case-insensitive), with a comment naming the
  dsh contract in `apps/cli/src/args.ts`.
- A shared target plan separates `runnable`, `skipped` (auto-discovered
  app-managed), and `rejected` (explicitly requested app-managed).
- `install` / `update` / `uninstall`:
  - auto targets: print one skip line, record `{skipped: "app-managed"}`,
    never spawn `dsh` for that profile, do not fail the command;
  - explicit `--profile desktop`: fail that action with guidance to use the
    desktop Plugins page, exit 1;
  - `--dry-run` produces the same skip/reject decisions without spawning.
- `status`: app-managed profiles skip the `dsh plugin list` spawn, report
  `management: "app"` plus the manifest version, and print "managed by the
  desktop app" instead of a list error.
- `check`: adds `management` to each entry so JSON consumers know where the
  update must happen; still read-only.
- No string matching on dsh output anywhere.

### R4. Docs and spec

- `commands-dsh.md` spec delta: ownership rule, unknown-identity rule,
  skip/reject semantics.
- DSH template + migration guide: one line that the desktop profile is updated
  from the app's Plugins page, never from `phronia dsh update`.
- Adapter-generations spec delta: evidence with an unknown adapter id is
  capability-authoritative but identity-unknown.

### R5. Tests

- Plugin: explicit precedence, host-service hit, module-resolution hit,
  ancestor walk, non-parseable version ignored, all probes miss -> null.
- Core: unknown-adapter evidence upgrades capabilities; known-mismatch
  evidence still ignored.
- CLI: auto-skip desktop on install/update/uninstall (no spawn), explicit
  desktop rejection, dry-run decisions, status `management` + no spawn,
  check JSON `management`, and the kleido-shaped scenario: old evidence with
  `dsh@unknown` reports `Schema: ok` and four features `ok`.
- All existing suites stay green.

## Non-goals

- No npm publish or version bump in this task (release is a separate gate).
- No retrying dsh commands to detect ownership; the reserved-name contract is
  authoritative and documented.
- No change to evidence file schema; `dsh@unknown` keeps its wire value and
  gains explicit semantics.
- No UI banner in the dsh client.

## Acceptance criteria

- In a project run by the desktop app at 2612.3.1, after rebuilding
  core+CLI, `phronia dsh status` prints `Schema: ok`, the four context
  features `ok`, and `Host profile desktop: ... (managed by the desktop app)`.
- `phronia dsh update --dry-run` prints desktop as skipped, not as a command.
- `phronia dsh update --profile desktop` exits 1 with the Plugins-page
  guidance and spawns nothing.
- A plugin built from this change writes `harnessVersion` + `adapterId:
  "dsh@v2"` when the host exposes app-boot, and still writes
  `dsh@unknown` when nothing resolves.
- `pnpm --filter @phronia/core test`, `@phronia/dsh test`,
  `@phronia/cli test`, lint and typecheck pass.
