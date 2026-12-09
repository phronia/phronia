# Implementation Plan

## Preconditions

- `prd.md` and `design.md` reviewed and approved.
- `task.py start .phronia/tasks/12-09-zcode-4x-onboarding` has been run.
- Working tree is clean except for this task's planning files.
- Baseline targeted tests pass before any edit:

```bash
pnpm build:cli
pnpm --filter @phronia/cli exec vitest run test/commands/context-shim.integration.test.ts
pnpm --filter @phronia/core exec vitest run test/platform/zcode.test.ts
```

If the baseline fails for unrelated reasons, record it before changing code.

## Ordered checklist

### 0. Prove the encoding regression first

1. Add the non-UTF-8 locale case to
   `packages/cli/test/commands/context-shim.integration.test.ts`:
   - env: `PYTHONIOENCODING=ascii`, `PYTHONUTF8=0`, `LC_ALL=C`, `LANG=C`;
   - run `--event session-start --platform claude`;
   - assert exit 0 and stdout contains `Phronia compact SessionStart context`
     and `✓`.
2. Run it against the current template and confirm it fails for the expected
   reason (`UnicodeDecodeError` / empty stdout), not for a fixture problem.
3. Keep this test as the regression gate.

### 1. Harden the shared shim

File: `packages/cli/src/templates/shared-hooks/phronia-hook.py`

1. Add `_force_utf8_stdio()` and call it first in `main()`.
2. Change `_call_core` to:
   - build a child env with `PYTHONUTF8=1` and `PYTHONIOENCODING=utf-8`;
   - pass `encoding="utf-8"`, `errors="replace"`, and `env=...` to
     `subprocess.run`.
3. Normalize `plan.stdout or ""`; return a clean error on empty output.
4. Catch `subprocess.TimeoutExpired` and `OSError` around both core calls and
   return exit 1 with a one-line stderr message.
5. Keep the existing `PHRONIA_HOOKS=0` / `PHRONIA_DISABLE_HOOKS=1` short circuit.

### 2. Harden the ZCode bridge

File: `packages/cli/src/templates/zcode/plugin.ts` (the `BRIDGE` string)

Change the `spawnSync` env to spread `process.env` and add
`PYTHONUTF8: "1"`, `PYTHONIOENCODING: "utf-8"`. Do not add context logic.

### 3. Propagate the dogfood copies

The three tracked copies are byte-identical to the template today. After the
template edit:

```bash
cp packages/cli/src/templates/shared-hooks/phronia-hook.py .claude/hooks/phronia-hook.py
cp packages/cli/src/templates/shared-hooks/phronia-hook.py .codex/hooks/phronia-hook.py
cp packages/cli/src/templates/shared-hooks/phronia-hook.py .cursor/hooks/phronia-hook.py
for f in .claude/hooks/phronia-hook.py .codex/hooks/phronia-hook.py .cursor/hooks/phronia-hook.py; do
  cmp -s "$f" packages/cli/src/templates/shared-hooks/phronia-hook.py || exit 1
done
```

Do not commit `.zcode/hooks/`; it is gitignored and machine-local.

### 4. Add the ZCode plugin support classifier

File: `packages/core/src/platform/zcode.ts`

1. Add `ZcodePluginSupport`, `KNOWN_ZCODE_PLUGIN_BUILDS`, and
   `classifyZcodePluginSupport`.
2. Add `pluginSupport`, `pluginInstalled`, and `pluginTrustRequired` to
   `ZcodePathState`.
3. Update `selectZcodePath` per the design:
   - dropped build + installed plugin → do not select `plugin`;
   - trust-required + installed plugin → select `plugin`, mark trust required
     without a handshake;
   - explicit pins keep priority.
4. Add `zcodePluginGuidance(state): string[]` with the two actionable message
   sets.

### 5. Wire doctor

File: `packages/cli/src/commands/doctor.ts`

1. Extend the `DoctorPlatformReport["zcode"]` shape with `pluginSupport` and
   `pluginTrustRequired`.
2. Populate them in `zcodeReport`.
3. Print `zcodePluginGuidance` lines directly under the existing
   `zcode path ...` line.
4. Include the same fields in `runZcodeDetectCommand` JSON and text output so
   scripted checks and `doctor` agree.

### 6. Tests

- `packages/core/test/platform/zcode.test.ts`
  - classifier boundaries: `3.16.3`, `3.17.0`, `3.17.1`, `3.17.2`, `3.18.2`,
    `3.19.0`, `4.2.0`, `4.2.0.11320`, `null`, `"garbage"`;
  - path selection for 3.16.3 / 3.18.2 / 4.2.0 with and without a handshake;
  - guidance lines for dropped and trust-required states.
- `packages/cli/test/templates/shared-hooks.test.ts`
  - template contains the UTF-8 `reconfigure` and subprocess `encoding`;
  - the three tracked dogfood copies equal the template.
- `packages/cli/test/commands/context-shim.integration.test.ts`
  - the new non-UTF-8 locale case.
- If an existing doctor snapshot asserts the ZCode block, update it to include
  the new fields/lines.

### 7. README replacement

Files: `README.md`, `README_CN.md`

1. Rewrite both around the structure in `design.md` §3.
2. Remove upstream navigation, badges, community links, star history, DeepWiki,
   ChatGPT, and `docs.trytrellis.app`.
3. Use `https://github.com/phronia/phronia` for repo/license/issues/stars.
4. Link docs to `https://github.com/phronia/phronia/tree/main/docs-site`.
5. Add the ZCode 4.x section in both languages with:
   - per-checkout generated files;
   - `phronia init` / `phronia update` / `phronia doctor --platform zcode`;
   - Settings → Plugins → project view → trust `phronia`;
   - trust applies to new sessions;
   - handshake verification.
6. Keep a single provenance section linking `NOTICE.md`,
   `docs/legal/modification-log.md`, and the upstream project.
7. Audit:
   ```bash
   grep -n "mindfold-ai/Trellis\|trytrellis" README.md README_CN.md
   ```
   The only allowed matches are in the provenance section.
8. Compare the EN/CN headings and ZCode steps for parity.

### 8. Record the rule in the spec

File: `.phronia/spec/cli/backend/platform-integration.md`

Add a short subsection under the ZCode/hook guidance:

- Python hook shims are locale boundaries: force UTF-8 stdio, call the CLI with
  `encoding="utf-8"`, and pass `PYTHONUTF8`/`PYTHONIOENCODING` to children.
- Never rely on the host to set UTF-8; ZCode 4.2 does, other hosts may not.
- ZCode project-plugin matrix: `<=3.16.3` automatic, `3.17.1–3.18.x` dropped,
  `>=3.19.0` per-workspace trust.

### 9. Final validation

```bash
pnpm check:layout
pnpm typecheck
pnpm lint
pnpm build:cli
pnpm --filter @phronia/core exec vitest run test/platform/zcode.test.ts
pnpm --filter @phronia/cli exec vitest run test/commands/context-shim.integration.test.ts
pnpm --filter @phronia/cli exec vitest run test/templates/shared-hooks.test.ts
pnpm test:core
pnpm test:cli
pnpm check:shims
pnpm verify
```

Manual checks:

- `phronia doctor --platform zcode` on the local 3.16.3 machine still reports
  a sane path and does not print 4.x guidance.
- On the Windows 4.2.0 host, after `phronia update` or
  `phronia doctor --platform zcode`, `phronia doctor` prints the trust-required
  line while no handshake exists, and stops printing it after a trusted new
  session writes `.phronia/.runtime/harness/zcode.json`.
- Run the patched shim on that host with `PYTHONIOENCODING=ascii` and confirm it
  emits SessionStart context instead of a traceback.

## Review gates

- **Gate A — Regression proof.** The new locale test fails before the shim
  change and passes after it; no other test behavior changes.
- **Gate B — Layer boundaries.** The shim owns encoding; the bridge only sets
  env; core owns classification; doctor only renders. No business logic moves
  into the bridge or the README.
- **Gate C — Version matrix.** Classifier tests cover every boundary and the
  Windows-style version string; dropped-build selection cannot claim `plugin`.
- **Gate D — Docs.** EN/CN parity, no upstream links outside provenance, ZCode
  steps match the observed 4.2.0 behavior.
- **Gate E — Full suite.** `pnpm verify` passes without new warnings.

## Rollback points

- After the shim + dogfood copies: revert those four files together.
- After the bridge: revert the `BRIDGE` env block only.
- After core/doctor: revert `zcode.ts`, the doctor wiring, and the new tests
  together; the old `unknown` output returns.
- After the READMEs: revert both files; no generated artifact depends on them.
- The spec change is documentation-only and can be reverted independently.

## Context manifests

`implement.jsonl` and `check.jsonl` are curated in the task directory. They list
the specs and research a sub-agent must read before editing; they do not replace
this plan.
