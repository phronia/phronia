# Spec delta: dsh host facts

Intent recorded for Phase 3.3. Do not apply this file directly from the code
task; sync through `phronia task spec plan|commit` after integration.

## Target files

- .phronia/spec/cli/backend/commands-dsh.md
- .phronia/spec/cli/backend/adapter-generations.md

## `.phronia/spec/cli/backend/commands-dsh.md`

Add to **Target selection**:

- `desktop` is reserved by dsh for the Electron application; dsh's launcher
  refuses every `--profile desktop` invocation by name. Treat ownership as a
  name contract (`DSH_APP_MANAGED_PROFILE`), never by parsing dsh output.
- A shared plan splits targets:
  - `runnable` — CLI-owned profiles;
  - `skipped` — auto-discovered app-managed profiles: action recorded
    `ok: true, skipped: "app-managed"`, one notice line, no `dsh` spawn, and
    the command does not fail because of it;
  - `rejected` — explicitly requested app-managed profiles: action
    `ok: false`, error points at the desktop Plugins page, exit 1, no spawn.
- `--dry-run` uses the same plan and prints `would skip:` / the guidance error
  without probing `dsh`.
- `status` never spawns `dsh plugin list` for an app-managed profile; it reads
  the manifest and reports `management: "app"` with the installed version.
- `check` reports `management: "app" | "cli"` per entry (read-only); an
  app-managed profile's update must happen in the app.

Add to **Failure behavior**:

- App-managed auto skip is not a failure; only an explicit request for it is.

## `.phronia/spec/cli/backend/adapter-generations.md`

Add to the evidence/handshake section:

- Adapter identity is a claim; capability events are observed facts.
  `dsh@unknown` means "the plugin could not resolve the runtime version", not
  "a different adapter". `resolveCapabilities` applies evidence when the
  reported adapter matches **or** is the unknown sentinel, after the platform
  and context-schema gates. A known, different adapter is still ignored.
- `doctor`/`dsh status` distinguish:
  - schema/context mismatch → drift;
  - unknown identity → `adapterUnknown`, not drift, with a human line that
    capability events still apply;
  - known different adapter → drift.
- Runtime version probing lives in `packages/dsh-plugin/src/host-version.ts`:
  explicit config → `pluginPackages.packageOf("@deepseek-ai/dsh-app-boot")`
  (the package dsh's `getDshRuntimeVersion()` reads) → the same packages via
  module resolution → ancestor `node_modules` walk → `null`. Only versions
  accepted by `parseDshVersion` count; out-of-range versions are still
  recorded so the evidence shows the real runtime.

## Related docs (not spec)

- `packages/cli/src/templates/dsh/DSH.md` and the migration guide now state
  that the desktop profile is updated from the app's Plugins page.
