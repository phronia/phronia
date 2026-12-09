# Design: ZCode 4.x onboarding and Windows hook I/O hardening

## Status

Draft for review. No implementation until the review gate passes.

## Architecture overview

The change is deliberately split along existing ownership boundaries:

| Layer | Owns | Files |
| --- | --- | --- |
| Core (`@phronia/core`) | Pure ZCode build/plugin classification and path state | `packages/core/src/platform/zcode.ts` |
| CLI | Doctor rendering, plugin installation, template distribution | `packages/cli/src/commands/doctor.ts`, `packages/cli/src/configurators/zcode-plugin.ts`, `packages/cli/src/templates/**` |
| Harness adapter shim | The only I/O boundary between a host and the core | `packages/cli/src/templates/shared-hooks/phronia-hook.py` |
| ZCode plugin bridge | ZCode-specific process launcher and environment hardening | `packages/cli/src/templates/zcode/plugin.ts` |
| Docs | Onboarding and operator guidance | `README.md`, `README_CN.md` |

The encoding fix must live in the shim, not the ZCode bridge, because the same
shim is installed for every Python-hook platform. The bridge gets the same
environment as defense in depth, but it is not the primary fix.

## 1. Locale-independent hook I/O

### Root cause

The shim uses:

```python
subprocess.run(..., text=True, capture_output=True, timeout=30)
```

`text=True` without `encoding` uses the process locale's preferred encoding.
On Chinese Windows that is cp936. The Node CLI writes UTF-8 bytes, so the
reader thread raises `UnicodeDecodeError`, `plan.stdout` becomes `None`, and
`json.loads(None)` raises `TypeError`. The same locale also makes
`sys.stdout` cp936, which cannot encode `✓` (U+2713) in the SessionStart
context.

This is already a project convention violation:
`.phronia/spec/cli/backend/script-conventions.md` requires
`text=True, encoding="utf-8", errors="replace"` for subprocess calls.

### Decision

Normalize at the shim boundary, once:

```python
def _force_utf8_stdio() -> None:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if stream is None:
            continue
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):
            # Non-reconfigurable streams keep the process default; the
            # subprocess boundary below is still explicit UTF-8.
            pass
```

Call it at the top of `main()`, before reading stdin or writing any output.

`_call_core` becomes:

```python
env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
return subprocess.run(
    command,
    input=json.dumps(request["input"]),
    text=True,
    encoding="utf-8",
    errors="replace",
    capture_output=True,
    timeout=30,
    env=env,
)
```

Notes:

- `errors="replace"` is intentional. A malformed byte in the core response
  should not abort a user's session; the JSON parser will still reject an
  invalid document and the shim reports a clean failure.
- The explicit `encoding` on `subprocess.run` fixes the decode side. The
  `reconfigure` call fixes the encode side. Both are needed; fixing only one
  still fails on cp936.
- Passing `PYTHONUTF8`/`PYTHONIOENCODING` to the child protects any Python
  helper the core may spawn in the future and keeps the contract visible.

### Failure semantics

`main()` wraps the two core calls:

- `TimeoutExpired` and `OSError` become a one-line stderr message and exit 1.
- `plan.returncode != 0` keeps the existing behavior.
- `plan.stdout` is normalized to `""`; empty output is an explicit
  `"core returned no output"` error, not a `TypeError`.
- `json.JSONDecodeError` keeps the existing clean error.

The shim never writes a partial hook envelope. A failed hook produces no
context and a visible stderr line, which is better than silently injecting
garbage.

### ZCode bridge defense

`packages/cli/src/templates/zcode/plugin.ts` changes the spawn environment:

```ts
env: {
  ...process.env,
  PYTHONUTF8: "1",
  PYTHONIOENCODING: "utf-8",
},
```

The bridge still delegates to `phronia hook`; it does not grow any context
logic.

### Tests

Extend `packages/cli/test/commands/context-shim.integration.test.ts`:

- Add a SessionStart case with
  `PYTHONIOENCODING=ascii`, `PYTHONUTF8=0`, `LC_ALL=C`, `LANG=C`.
- Assert exit 0 and that stdout contains `Phronia compact SessionStart context`
  and `✓`.
- Keep the existing UTF-8 cases untouched.

Add a guard in `packages/cli/test/templates/shared-hooks.test.ts` that the
template contains both `reconfigure(encoding="utf-8"` and
`encoding="utf-8",` so a future refactor cannot silently drop the boundary.

Add a dogfood invariant test: the three tracked copies
(`.claude/hooks/phronia-hook.py`, `.codex/hooks/phronia-hook.py`,
`.cursor/hooks/phronia-hook.py`) are byte-identical to the template. This is
already true today; the test protects it.

## 2. Version-aware ZCode plugin support

### Classification

Add to `packages/core/src/platform/zcode.ts`:

```ts
export type ZcodePluginSupport =
  | "project-plugin-auto"
  | "project-plugin-dropped"
  | "project-plugin-trust-required"
  | "unknown";

export const KNOWN_ZCODE_PLUGIN_BUILDS = [
  {
    range: "<3.17.0",
    class: "project-plugin-auto",
    note: "project plugins.dirs load automatically",
  },
  {
    range: ">=3.17.1 <3.19.0",
    class: "project-plugin-dropped",
    note: "project plugins.dirs are silently dropped",
  },
  {
    range: ">=3.19.0",
    class: "project-plugin-trust-required",
    note: "project plugins load only after per-workspace trust",
  },
] as const;

export function classifyZcodePluginSupport(
  version: string | null,
): ZcodePluginSupport {
  if (!version || !parseSemver(version)) return "unknown";
  for (const build of KNOWN_ZCODE_PLUGIN_BUILDS) {
    if (satisfiesRange(version, build.range)) return build.class;
  }
  return "unknown";
}
```

Why `>=3.17.1` rather than `>=3.17.0`: the regression is observed in 3.17.1
(the user's issue) and 3.17.2. There is no evidence that 3.17.0 dropped the
directories, so it stays `unknown` rather than being guessed. `parseSemver`
already extracts `4.2.0` from `4.2.0.11320`, so Windows file versions classify
correctly.

### Path state

Keep `classifyZcodeVersion` unchanged: it answers "do project hooks run?", which
is a different question from "does a project plugin dir load?".

Extend `ZcodePathState`:

```ts
export interface ZcodePathState {
  selected: ZcodePath;
  build: ZcodeBuild;
  trust: "assumed" | "confirmed" | "unknown";
  reason: string;
  pluginSupport: ZcodePluginSupport;
  pluginInstalled: boolean;
  pluginTrustRequired: boolean;
}
```

`selectZcodePath` computes:

```ts
const pluginSupport = classifyZcodePluginSupport(input.version ?? null);
const pluginTrustRequired =
  pluginSupport === "project-plugin-trust-required" &&
  Boolean(input.pluginInstalled) &&
  !handshakeFresh;
```

Selection rules:

1. Explicit pins keep priority. A `pin: "plugin"` still selects the plugin, but
   the state carries the support class and trust-required flag.
2. `pluginInstalled && pluginSupport === "project-plugin-dropped"`: do **not**
   return `plugin`. Continue to the handshake/project-hooks/prelude logic and
   set the reason to `project plugin ignored by ZCode 3.17.1–3.18.x`.
3. `pluginInstalled && pluginSupport === "project-plugin-trust-required"`:
   return `plugin`; `trust` is `confirmed` with a handshake, otherwise
   `assumed`; `pluginTrustRequired` is true without a handshake; reason is
   `project plugin installed; workspace trust required` when pending.
4. `pluginInstalled && (auto | unknown)`: existing behavior.
5. No plugin: `pluginTrustRequired` is false.

This keeps the decision table in core, where it is testable, and keeps the
doctor command responsible only for rendering.

### Guidance helper

Add a pure function in core:

```ts
export function zcodePluginGuidance(state: ZcodePathState): string[] {
  if (!state.pluginInstalled) return [];
  if (state.pluginSupport === "project-plugin-dropped") {
    return [
      "This ZCode build ignores project plugins.dirs (3.17.1–3.18.x).",
      "Upgrade to ZCode >=3.19.0, or pin ZCode <=3.16.3 for automatic loading.",
    ];
  }
  if (state.pluginSupport === "project-plugin-trust-required" && state.pluginTrustRequired) {
    return [
      "Workspace plugin trust required: open ZCode Settings → Plugins → project view,",
      'trust "phronia", then start a new session.',
    ];
  }
  return [];
}
```

`doctor.ts` prints these lines under the existing
`zcode path ...` line. `runZcodeDetectCommand` prints them too, so the
scriptable path and the human path agree.

`init`/`update` do not gain a new warning. The existing
`"Phronia plugin installed for this workspace; start a new session."` message
stays; the README and `doctor` carry the trust instruction. This avoids
version-agnostic noise in every run and keeps the guidance in one place.

### Tests

`packages/core/test/platform/zcode.test.ts`:

- `classifyZcodePluginSupport`: `3.16.3`, `3.17.0`, `3.17.1`, `3.17.2`,
  `3.18.2`, `3.19.0`, `4.2.0`, `4.2.0.11320`, `null`, `"garbage"`.
- `selectZcodePath` with `pluginInstalled` for 3.16.3, 3.18.2, 4.2.0:
  - 3.16.3: `selected.kind === "plugin"`, `pluginTrustRequired === false`.
  - 3.18.2: `selected.kind !== "plugin"`, reason mentions the dropped build.
  - 4.2.0 without handshake: `selected.kind === "plugin"`,
    `pluginTrustRequired === true`.
  - 4.2.0 with handshake: `trust === "confirmed"`,
    `pluginTrustRequired === false`.
- `zcodePluginGuidance` returns the trust-required lines for 4.2.0 and the
  dropped-build lines for 3.18.2.
- Existing hook-generation tests for 3.7/3.8 remain unchanged.

A doctor integration test is optional: the pure helper is the contract, and
the command is a one-line printer. Add one if the existing doctor test harness
makes it cheap without a real harness binary; otherwise verify with
`phronia doctor --platform zcode` manually in `implement.md`.

## 3. README replacement

### Link policy

- Canonical repository: `https://github.com/phronia/phronia`.
- License: `https://github.com/phronia/phronia/blob/main/LICENSE`.
- Issues: `https://github.com/phronia/phronia/issues`.
- Docs until a hosted domain exists:
  `https://github.com/phronia/phronia/tree/main/docs-site`.
- No `mindfold-ai/Trellis`, no `docs.trytrellis.app`, no Discord, DeepWiki,
  ChatGPT, or star-history links in navigation, badges, or community sections.
- One provenance section may link the upstream project, `NOTICE.md`, and
  `docs/legal/modification-log.md`.

### Structure (both languages)

1. Logo and one-paragraph positioning.
2. Badges: npm version, npm downloads, license, stars, issues.
3. Navigation: Docs, Quick Start, Supported Platforms, ZCode 4.x.
4. Why Phronia (five capability rows).
5. Prerequisites: Node >=18, Python >=3.9.
6. Quick Start: install, `phronia init -u <name>`, platform flags.
7. **ZCode 4.x** section (new):
   - `.zcode/config.json`, `.zcode/hooks/`, `.zcode/plugins/phronia/` are
     generated per checkout and gitignored;
   - new project: `phronia init -u <name>`;
   - existing project or fresh clone: `phronia update` or
     `phronia doctor --platform zcode`;
   - ZCode 3.19+ requires Settings → Plugins → project view → trust
     `phronia`;
   - trust applies to new sessions, not the open one;
   - proof: `phronia doctor --platform zcode` and the handshake file
     `.phronia/.runtime/harness/zcode.json`.
8. How to use / how it works (keep, trim upstream-specific claims).
9. Parallel tasks (keep, trim).
10. FAQ (keep relevant answers; remove upstream product references).
11. License and provenance.

The Chinese README mirrors the same structure and the same ZCode section.

### Not in scope

`docs-site/` is a submodule and still upstream-branded. The README links to the
tree, not to a claimed Phronia docs site. A follow-up task can rebrand it.

## 4. Compatibility and risks

- **Python 3.9+.** `TextIOWrapper.reconfigure` exists on 3.7+; the guard covers
  exotic streams. `encoding=` on `subprocess.run` is available on 3.6+.
- **ZCode 3.16.3 / 3.18.x / 4.2.0.** The classifier is additive; the hook path
  state machine for 3.7/3.8 remains unchanged.
- **Windows file versions.** `parseSemver` extracts the leading `major.minor.patch`
  from `4.2.0.11320`; tests pin this behavior.
- **Masking invalid bytes.** `errors="replace"` can hide a real encoding bug;
  the JSON parse still fails on a malformed document, and the regression test
  asserts the valid path.
- **Doctor output changes.** Any snapshot test that asserts the exact ZCode
  block must be updated. Search tests before editing.
- **README links.** If a hosted Phronia docs domain exists later, replace the
  GitHub tree link in one place.

## 5. Rollback

- Revert the shim template and the three dogfood copies together; they are
  byte-identical today.
- Revert the bridge environment addition; no project files depend on it.
- Revert the core classifier and doctor lines; the old `unknown` behavior is
  restored.
- Revert the READMEs; no generated artifact depends on them.
- No migrations, no stored state, no version bump required by this task.

## 6. File map

| File | Change |
| --- | --- |
| `README.md` | Replace upstream-branded content; add ZCode 4.x |
| `README_CN.md` | Same, in Chinese |
| `packages/cli/src/templates/shared-hooks/phronia-hook.py` | UTF-8 stdio, explicit subprocess encoding, failure handling |
| `packages/cli/src/templates/zcode/plugin.ts` | Bridge child env `PYTHONUTF8` / `PYTHONIOENCODING` |
| `.claude/hooks/phronia-hook.py` | Dogfood copy, byte-identical |
| `.codex/hooks/phronia-hook.py` | Dogfood copy, byte-identical |
| `.cursor/hooks/phronia-hook.py` | Dogfood copy, byte-identical |
| `packages/core/src/platform/zcode.ts` | Plugin support classifier, state fields, guidance helper |
| `packages/cli/src/commands/doctor.ts` | Print guidance lines |
| `packages/core/test/platform/zcode.test.ts` | Classifier/path/guidance tests |
| `packages/cli/test/commands/context-shim.integration.test.ts` | Non-UTF-8 locale regression |
| `packages/cli/test/templates/shared-hooks.test.ts` | Encoding guard + dogfood equality |
| `.phronia/spec/cli/backend/platform-integration.md` | Record the encoding boundary and ZCode plugin matrix |
