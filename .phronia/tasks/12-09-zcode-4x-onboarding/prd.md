# PRD: ZCode 4.x onboarding and Windows hook I/O hardening

## Status

Planning. Existing task, created with `--no-start`; implementation begins only
after this PRD, `design.md`, and `implement.md` are reviewed.

## Background

Three problems surfaced together on a real Windows 11 ARM64 checkout running
ZCode 4.2.0.11320:

1. The project was a fresh clone. ZCode's generated files
   (`.zcode/config.json`, `.zcode/hooks/`, `.zcode/plugins/`) are gitignored and
   had never been created on that machine, so ZCode had no plugin to list. After
   `phronia doctor --platform zcode` generated them and the user trusted the
   workspace plugin in Settings, the SessionStart hook loaded correctly.
2. `README.md` / `README_CN.md` are still upstream-branded. The name and logo
   were changed, but the navigation, badges, community links, and docs URLs all
   point at `mindfold-ai/Trellis` and `docs.trytrellis.app`. There is no Phronia
   onboarding path and no explanation of ZCode 4.x per-checkout initialization or
   workspace plugin trust.
3. The shared Python shim assumes a UTF-8 locale. On Chinese Windows (cp936),
   `subprocess.run(..., text=True)` decodes the Node CLI's UTF-8 stdout with GBK
   and crashes; `sys.stdout` also cannot encode characters such as `✓`. ZCode
   4.2 happens to inject `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8` into hook
   processes, which masks the bug there, but every other Python-hook platform
   (Claude Code, Cursor, Codex, etc.) still runs the same shim without that
   protection.

ZCode also changed project-plugin support across releases: 3.17.1–3.18.x
silently dropped project `plugins.dirs`; 3.19.0 restored it behind explicit
per-workspace trust. The current ZCode build classifier only knows the 3.7/3.8
hook generation, so `doctor` reports `unknown` and cannot explain either the
plugin gap or the trust gate.

## Problem statements

- **P1 — Onboarding docs are upstream-owned.** A new Phronia user cannot tell
  from the README how to install, initialize per checkout, or activate the ZCode
  plugin, and is sent to another product's docs and community.
- **P2 — Hook I/O is locale-dependent.** The shared shim violates the project's
  own Python convention (`encoding="utf-8", errors="replace"`) and can crash a
  session before it injects any context on non-UTF-8 Windows locales.
- **P3 — ZCode plugin support is not version-aware.** `doctor` cannot distinguish
  "plugin missing", "plugin ignored by this build", and "plugin installed but
  awaiting workspace trust", so users debug the wrong layer.

## Goals

- **G1** Make the README the canonical Phronia onboarding surface, including a
  concrete ZCode 4.x setup path that covers per-checkout generation and
  workspace trust.
- **G2** Make the shared Python hook shim locale-independent: UTF-8 input,
  UTF-8 child-process decoding, UTF-8 output, and no crash when the core fails.
- **G3** Make ZCode plugin support explicit by version so `doctor` gives the
  correct next action instead of `unknown`.
- **G4** Leave the repository easier to maintain: one encoding boundary, one
  version-classification helper, tests that fail on regression, and docs that
  match the actual host behavior.

## Non-goals

- A user-level thin loader for ZCode 3.17.1–3.18.x. It is a viable fallback and
  was discussed, but it is a separate feature with its own security tradeoffs.
- Rebranding the whole `docs-site/` submodule (its `docs.json` still says
  "Trellis Doc" and its pages are upstream). README links must be honest until a
  hosted Phronia docs site exists; the docs-site rebrand is a follow-up task.
- Writing ZCode workspace-plugin trust records automatically. Trust is an
  explicit user decision; the product must not forge it.
- Changing `plugins.dirs` from an absolute path to a relative path. Relative
  paths only resolve against the project root on ZCode >=3.19, so this needs its
  own version-aware configurator design.
- Replacing every remaining `trellis` literal in specs or templates.

## Users and scenarios

- A developer clones a Phronia-managed repository on a new machine and opens it
  in ZCode 4.2. The README explains that `.zcode` is generated per checkout, and
  `phronia doctor --platform zcode` creates it.
- The same developer trusts the workspace plugin in ZCode Settings, starts a new
  session, and sees Phronia context instead of debugging an empty plugin list.
- A Windows developer on a Chinese locale uses Claude Code or Cursor with the
  same Phronia project. Hooks must work without requiring a global
  `PYTHONUTF8=1` setting.
- A maintainer runs `phronia doctor --platform zcode` on ZCode 3.18 and is told
  that project plugins are ignored there, instead of being told the path is
  "unknown".
- A maintainer runs `phronia doctor --platform zcode` on 4.2 with a plugin
  installed but no handshake, and is told to trust the plugin in Settings.

## Requirements

### R1. Phronia-owned README

- R1.1 Replace `README.md` and `README_CN.md` with Phronia-owned content. Remove
  upstream navigation, star-history, Discord, DeepWiki, ChatGPT, and
  `docs.trytrellis.app` links.
- R1.2 Use the canonical repository `https://github.com/phronia/phronia` for
  license, issues, and stars. Until a hosted Phronia docs domain exists, docs
  links point at the in-repo `docs-site/` tree rather than an invented URL.
- R1.3 Add a ZCode 4.x section in both languages covering:
  - generated `.zcode` files are gitignored and must exist per checkout;
  - `phronia init -u <name>` for a new project, `phronia update` for an existing
    project, and `phronia doctor --platform zcode` as the repair path;
  - ZCode 3.19+ (including 4.x) requires a per-workspace plugin trust in
    Settings → Plugins → project view;
  - trust applies to new sessions, not the open one;
  - a successful handshake is the proof that hooks run.
- R1.4 Keep AGPL-3.0 attribution and upstream provenance. A single "License &
  provenance" link to `NOTICE.md`, `docs/legal/modification-log.md`, and the
  upstream project is allowed; upstream links must not appear in navigation,
  badges, or community sections.
- R1.5 Keep the remaining README claims accurate. Remove claims that depend on
  the upstream product (Discord, star history, DeepWiki, hosted docs).

### R2. Locale-independent hook I/O

- R2.1 `phronia-hook.py` reconfigures `stdin`, `stdout`, and `stderr` to UTF-8
  at startup, tolerating streams that do not support `reconfigure` and streams
  that are `None`.
- R2.2 `_call_core` runs the CLI with `encoding="utf-8"` and
  `errors="replace"`, and passes `PYTHONUTF8=1` and `PYTHONIOENCODING=utf-8` to
  the child process.
- R2.3 The shim handles a `None`/empty stdout, `subprocess.TimeoutExpired`, and
  `OSError` without raising an uncaught exception. Core failure remains a
  non-zero exit with a self-contained stderr message, so the harness can show a
  hook error rather than silently losing context.
- R2.4 The ZCode plugin bridge sets `PYTHONUTF8=1` and
  `PYTHONIOENCODING=utf-8` for the `phronia hook` child as defense in depth.
- R2.5 A regression test runs the real shim with `PYTHONIOENCODING=ascii` and
  `PYTHONUTF8=0` and asserts that a SessionStart response containing `✓` is
  produced with exit 0. The test must fail against the pre-fix template.

### R3. Version-aware ZCode plugin support

- R3.1 Add a pure classifier in `@phronia/core`:

  | Version | Class |
  | --- | --- |
  | `<=3.16.x` | `project-plugin-auto` |
  | `3.17.1–3.18.x` | `project-plugin-dropped` |
  | `>=3.19.0` | `project-plugin-trust-required` |
  | missing / unparseable | `unknown` |

- R3.2 `selectZcodePath` carries the plugin support class. When the class is
  `project-plugin-dropped`, it must not report an installed project plugin as
  the active path; it falls back with a reason that names the build gap.
- R3.3 `doctor --platform zcode` prints actionable guidance:
  - trust-required and no handshake: open Settings → Plugins → project view,
    trust Phronia, then start a new session;
  - dropped: this build ignores project plugins; upgrade to >=3.19 or pin
    <=3.16.3;
  - confirmed handshake: keep the existing confirmed output.
- R3.4 The guidance is produced by a pure, unit-tested helper rather than
  string-building inside the doctor command.
- R3.5 Unit tests cover the range boundaries (`3.16.3`, `3.17.0`, `3.18.2`,
  `3.19.0`, `4.2.0`, `4.2.0.11320`, `null`) and the path-selection behavior for
  the dropped and trust-required classes.

### R4. Quality and maintainability

- R4.1 No new runtime dependencies.
- R4.2 Python support remains 3.9+; `reconfigure` exists on 3.7+ and the code
  degrades safely if it is unavailable.
- R4.3 Tracked dogfood copies (`.claude/hooks/phronia-hook.py`,
  `.codex/hooks/phronia-hook.py`, `.cursor/hooks/phronia-hook.py`) are updated
  in lockstep with the template.
- R4.4 The encoding rule is recorded in the platform-integration spec so the
  next adapter does not repeat the bug.
- R4.5 `pnpm check:shims`, `pnpm typecheck`, `pnpm lint`, `pnpm test:core`,
  `pnpm test:cli`, and the final `pnpm verify` pass.

## Acceptance Criteria

- [ ] `README.md` and `README_CN.md` contain no navigation, badge, or community
  links to `mindfold-ai/Trellis` or `docs.trytrellis.app`; the only upstream link
  is the provenance section.
- [ ] Both READMEs contain the ZCode 4.x section with per-checkout generation,
  workspace trust, new-session requirement, and handshake verification.
- [ ] The shim regression test fails on the pre-fix template and passes after
  the fix under `PYTHONIOENCODING=ascii` / `PYTHONUTF8=0`.
- [ ] `phronia doctor --platform zcode` on a 4.2 checkout with an installed,
  unhandshaked plugin prints the trust-required guidance.
- [ ] `classifyZcodePluginSupport` tests cover all range boundaries and the
  Windows-style `4.2.0.11320` version string.
- [ ] `selectZcodePath` does not report `plugin` as the active path for
  `3.17.1`–`3.18.x` when a plugin directory exists.
- [ ] Tracked dogfood hook copies match the template.
- [ ] `pnpm verify` passes.

## Open questions

- **Canonical docs URL.** Default for this task: link to
  `https://github.com/phronia/phronia/tree/main/docs-site`. Replace with a
  hosted domain when one exists.
- **Docs-site rebrand scope.** Default: out of scope; the README must not claim
  the docs site is already Phronia-branded.
- **Trust warning in `init`/`update`.** Default: keep `doctor` as the canonical
  guidance surface and add only a short version-agnostic note if it does not
  duplicate output. Final decision in `design.md`.

## References

- `docs/adr/0015-zcode-project-plugin.md`
- `docs/adr/0002-naming-and-migration.md`
- `.phronia/spec/cli/backend/platform-integration.md`
- `.phronia/spec/cli/backend/script-conventions.md`
- `packages/cli/src/templates/shared-hooks/phronia-hook.py`
- `packages/cli/src/templates/zcode/plugin.ts`
- `packages/core/src/platform/zcode.ts`
- `packages/cli/src/commands/doctor.ts`
