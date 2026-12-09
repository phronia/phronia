# Spec delta: ZCode 4.x onboarding and hook I/O

Intent for Phase 3.3. Apply this after the task is integrated, then record it
with `phronia task spec plan|commit`. Do not commit `.phronia/spec/**` from the
code task.

## Target files

- `.phronia/spec/cli/backend/platform-integration.md`

## Intended changes

Insert a new subsection immediately after the existing "CWD Robustness" ZCode
paragraph and before "Why No State Machine / No Extra `task.json` Fields":

~~~~markdown
### Python Hook I/O and ZCode Plugin Support

Python hook shims are the locale boundary between a host and the core. Every
shim must:

- call `sys.stdin/stdout/stderr.reconfigure(encoding="utf-8", errors="replace")`
  at startup, tolerating streams that cannot be reconfigured;
- run `phronia context` with `encoding="utf-8", errors="replace"` and pass
  `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8` to the child.

Do not rely on the harness to set UTF-8. ZCode 4.2 injects those variables into
hook processes, but Claude Code, Cursor, and other hosts do not; a Chinese
Windows (cp936) host otherwise raises `UnicodeDecodeError` while decoding the
core's UTF-8 JSON and `UnicodeEncodeError` while writing characters such as `✓`.

ZCode project plugin support is versioned independently from project hook
support:

| ZCode | Project `plugins.dirs` |
| --- | --- |
| `<=3.16.3` | loaded automatically |
| `3.17.1–3.18.x` | silently dropped |
| `>=3.19.0` | loaded only after per-workspace trust |

`classifyZcodePluginSupport()` in `@phronia/core` is the source of truth;
`doctor` renders `zcodePluginGuidance()` instead of re-deriving the matrix.
The plugin path state must never report an installed project plugin as active
on a build that drops `plugins.dirs`.
~~~~

## Rationale

The shared shim is installed for every Python-hook platform, not only ZCode.
ZCode 4.2 happens to inject `PYTHONUTF8` / `PYTHONIOENCODING`, which masked the
cp936 crash there; Claude Code, Cursor, Codex, and the other Python-hook hosts
do not. The shim must therefore own its encoding boundary instead of depending
on the host locale.

Project plugin support is a separate version axis from project hook support.
Recording the `<=3.16.3` / `3.17.1–3.18.x` / `>=3.19.0` matrix prevents the next
adapter or doctor change from treating an ignored plugin directory as an active
integration path.

## Verification

- `pnpm --filter @phronia/cli exec vitest run test/commands/context-shim.integration.test.ts`
  includes the non-UTF-8 locale case.
- `pnpm --filter @phronia/core exec vitest run test/platform/zcode.test.ts`
  covers the plugin support boundaries and guidance.
- `phronia doctor --platform zcode` prints the trust-required guidance for
  ZCode 4.x with an installed but unhandshaked plugin, and the dropped-build
  guidance for 3.17.1–3.18.x.
