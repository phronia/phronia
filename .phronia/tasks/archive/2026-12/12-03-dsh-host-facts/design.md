# Design: dsh host facts

## Layer map

```
@phronia/dsh (plugin)          @phronia/core                 @phronia/cli
─────────────────────         ─────────────────            ─────────────────
host-version.ts               platform/capabilities.ts      commands/dsh.ts
  environment probing           evidence merge rule           profile ownership plan
compat.ts (pure mapping)      platform/features.ts           status/check reporting
index.ts wiring                 (unchanged)                  CLI wiring
```

The three layers share vocabulary, not code:

- **Identity** (`harnessVersion`, `adapterId`) is a *claim*.
- **Capabilities** (`events`, `capabilities`) are *observed facts*.
- **Ownership** (`management`) is a *host contract* (reserved profile name).

## R1. Plugin version probing

`compat.ts` keeps `parseDshVersion`, `adapterIdForHarnessVersion`, and the
background matrix. Environment probing moves to `host-version.ts`:

```ts
export interface HostVersionInput {
  explicit?: string | null;
  packageVersion?: (name: string) => string | null; // host service or resolver
  packageRoot?: string;                              // own package dir
  readFile?: (path: string) => string | null;
}

export function detectHarnessVersion(input: HostVersionInput = {}): string | null
```

Order (first parseable value wins):

1. `explicit` from `config.harnessVersion`.
2. For each of `@deepseek-ai/dsh-app-boot`, `@deepseek-ai/dsh`:
   a. `packageVersion(name)` — implemented in `index.ts` from
      `ctx.get("pluginPackages")?.packageOf(name, import.meta.url)`. That
      service returns `{version}` and is dsh's own deterministic lookup.
   b. `packageVersion` fallback: `createRequire(import.meta.url).resolve(name)`
      then walk up to the owning `package.json` (tolerates missing subpath
      exports; dsh-context uses the same trick).
   c. Ancestor walk from `packageRoot`: `<dir>/node_modules/<name>/package.json`
      up to the filesystem root (covers pnpm layouts and CLI installs).
3. `null` when nothing parseable is found.

Why app-boot first: dsh's `getDshRuntimeVersion()` reads app-boot's manifest,
so app-boot's version *is* the runtime version. `@deepseek-ai/dsh` is the
fallback when a profile installs it directly. `dsh-session*` versions are not
used as an anchor: only packages whose version tracks the runtime may set the
adapter.

Identity mapping stays in `adapterIdForHarnessVersion(version)`. A version
outside both shard ranges is still recorded verbatim; `index.ts` maps a `null`
adapter to the `dsh@unknown` sentinel, so evidence shows both the real version
and the unclaimed identity.

## R2. Core evidence rule

`resolveCapabilities` currently:

```ts
if (adapterId && evidence.adapterId !== adapterId) return profile;
```

New rule:

```ts
if (
  adapterId &&
  evidence.adapterId !== adapterId &&
  !isUnknownDshAdapterId(evidence.adapterId)
) return profile;
```

- Known contradiction (`dsh@v1` evidence under `dsh@v2`) still discards.
- Unknown identity applies capability facts after the unchanged gates:
  same platform, compatible context schema.
- `DSH_UNKNOWN_ADAPTER_ID` / `isUnknownDshAdapterId` live next to
  `resolveCapabilities` so both core and CLI use one definition.

`pluginDriftReason` (CLI) splits drift from identity uncertainty:

- schema/context mismatch → drift;
- `dsh@unknown` → not drift; report `adapterUnknown: true` and print
  "evidence adapter unknown; capabilities verified from events".
- known different adapter → drift.

## R3. Profile ownership plan

A pure planner keeps three commands consistent:

```ts
type Management = "cli" | "app";
interface TargetPlan {
  runnable: string[];
  skipped: { profile: string; reason: "app-managed" }[];
  rejected: { profile: string; reason: "app-managed" }[];
}
export function planDshTargets(targets: readonly string[], explicit: ReadonlySet<string>): TargetPlan
```

- `managementOf(profile) = profile.toLowerCase() === "desktop" ? "app" : "cli"`
  with a comment citing `rejectElectronProfile` in dsh `apps/cli/src/args.ts`.
- Auto-discovered app-managed profile → `skipped`, `ok: true`,
  `skipped: "app-managed"`, no spawn, notice printed.
- Explicitly requested app-managed profile → `rejected`, action
  `ok: false`, error text points at the desktop Plugins page, exit 1.
- `--dry-run` uses the same plan: prints `would skip:` for skipped and the
  guidance error for rejected.
- `status` does not spawn for app-managed profiles; `installed` comes from the
  manifest declaration and `installedVersion` from `node_modules`.
- `check` adds `management` to each entry; it never spawns anyway.
- Action types gain `skipped?: "app-managed"`; `management` is added to host
  and check entries. Both are additive JSON changes.

## Compatibility / rollout

- Core reading unknown-adapter evidence fixes already-written 2612.3.1
  evidence; no plugin reinstall is needed for the status output.
- The plugin probe change only affects future evidence; old evidence stays
  valid under the new rule.
- CLI ownership logic is name-based because dsh is name-based. No stderr
  parsing, no probe round-trip.
- Releases: core+CLI can ship first; the plugin probe ships in the next
  `@phronia/dsh` version. Descriptions and docs must not claim the plugin was
  reinstalled.

## Risks

- **app-boot is not in every profile's node_modules.** The host service and
  runtime resolver are the primary path; ancestor walk is only a fallback.
  Failure degrades to `dsh@unknown`, which R2 makes non-fatal.
- **A third-party package named `@deepseek-ai/dsh` could shadow.** dsh's
  runtime resolver binds official names to the installation, and the
  service probe runs first, so shadowing requires bypassing dsh's own lookup.
- **Future adapters.** A 0.3.x runtime records `0.3.x` with unknown identity;
  capability events still apply, and status tells the truth instead of
  claiming drift.

## Rollback

Core rule is a one-line guard flip; CLI planner is additive; plugin probe is
a new module with a thin call-site change. No state or schema migration.
