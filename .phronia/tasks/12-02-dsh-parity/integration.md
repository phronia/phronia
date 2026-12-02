# Integration report: dsh parity

Date: 2026-12-02
Parent task: `12-02-dsh-parity`
Status: released as `2612.2.3`; real-host acceptance passed for main context
injection, admission deny, child context + role skill, and fail-closed wait.
The marketplace and docs-site forks are integrated.

## Commit chain

The four child phases are a linear branch chain on top of `main` (`fc35d3e9`):

| Phase | Branch | Commit |
| --- | --- | --- |
| 0 | `phronia/dsh-native-subagent-baseline` | `6b7d5735` feat(dsh): add native subagent baseline and workflow routing |
| 1 | `phronia/dsh-host-plugin-foundation` | `e4b7a047` feat(dsh): add host plugin foundation and runtime evidence |
| 2 | `phronia/dsh-host-plugin-subagent-wait-commands` | `06f3ea95` feat(dsh): add subagent admission, wait, and commands |
| 3 | `phronia/dsh-version-matrix-and-docs` | `51ae6f86` feat(dsh): add version matrix, gated e2e, and release lockstep |

The chain was fast-forwarded into `main` and released, then two real-host
bugfix releases followed:

- `b13e9d50` marketplace fork pointer (`phronia/marketplace` @ `62a77c9`).
- `87ddfc4e` fix(dsh): load and inject correctly on real dsh 0.2.2.
- `7e9e76f8` chore(release): 2612.2.2.
- `966ad1df` fix(dsh): bound phronia_wait with the host timeout.
- `453b0a7b` chore(release): 2612.2.3.
- `3acedc24` docs-site fork + DeepSeek Harness migration guide pointer.

Release `2612.2.3`:

- Tag: `v2612.2.3`.
- GitHub Release: <https://github.com/phronia/phronia/releases/tag/v2612.2.3>.
- Publish run `46912822198`: success; npm `latest` for `@phronia/core`,
  `@phronia/cli`, and `@phronia/dsh` is `2612.2.3`.
- `2612.2.2` was the first real-host bugfix release and is superseded.
- Docs-site fork: `phronia/docs` commit `0f27627` (migration guide);
  main-repo pointer `3acedc24`.
- Marketplace fork pointer: `phronia/marketplace` @ `62a77c9`.

The `CI` workflow on the push failed before running project tests because
`actions/setup-python@v7` cannot find Python 3.9 on Ubuntu 26.04. The same
failure exists on the scheduled runs and is unrelated to this release. The
publish workflow passed.

## What is implemented

- Project assets: `.agents/skills`, `.dsh/skills/phronia-{start,continue,finish-work}`,
  child-only `.dsh/skills/phronia-agent-{research,implement,check}`,
  `.dsh/DSH.md`.
- Native dsh sub-agent dispatch with foreground fallback; `Active task:` first;
  no polling/sleep.
- Nested-host identity: `DSH_PHRONIA_CONTEXT_ID` -> `DSH_SHELL=1` +
  `DSH_SESSION_ID` -> `PHRONIA_CONTEXT_ID`.
- `@phronia/dsh` profile plugin: `agent/pre-step` session-start/user-prompt
  injection, shell identity, handshake evidence.
- `tools/pre-execute` admission only (`allow | deny | cancel | ask`); no
  argument rewrite and no pre-tool context attachment.
- Child first-step `agent/pre-step` push context, deduped against the cached
  dispatch plan.
- `phronia_wait` over `subagent/end`, fail-closed on
  completed/failed/aborted/refused/max-tokens/unknown; no polling.
- Commands `/phronia-status`, `/phronia-finish`, `/phronia-doctor`;
  `recordInput:false`, read-only/scope-bound.
- Runtime evidence overlay, evidence-aware `featureStatus`/doctor,
  schema-drift detection.
- `phronia dsh install|status|update|uninstall`; `init --dsh` and
  `--with-dsh-plugin`.
- dsh `v1` / `v2` adapters, `dsh --version` probe, contract fixtures,
  data-driven background matrix.
- Three-package release lockstep for `@phronia/core`, `@phronia/cli`,
  `@phronia/dsh`; CI publish steps; packed-plugin verification.
- Spec, ADR-0016, platform map, generated matrix, and a ZCode-to-dsh
  migration guide.

## Verification

- `pnpm verify`: pass (all workspaces).
- `pnpm test:contract`, `pnpm test:parity`, `pnpm test:idempotence`: pass.
- `release-preflight check-versions`: core = cli = dsh `2612.2.3`.
- `release-preflight verify-packed-dsh`: `lib/` + `cordis.patch.yml` +
  `engines.dsh >=0.1.0-rc.6 <0.3.0`; no runtime deps/peers.
- `release-preflight publish-plan`: all three packages publish on the new
  version; `2612.2.3` is on npm `latest`.
- `platforms --check`: 22 platforms.

## Known gaps

1. **`phronia_wait` pre-settlement race.** The plain `subagent` tool result
   exposes only the activation name, not the child session id, and the host
   `subagents` service has no replayable settlement record for that child. If
   the parent calls `phronia_wait` after the child already settled, the wait
   has no event to observe. The tool now declares `timeoutMs: 120000`, so the
   host timeout aborts the call and returns a fail-closed `aborted` result
   instead of hanging. Calling wait while the child is running is the intended
   path; a future host-catalog/settlement replay would remove the race.
2. **E2E harness transcript markers.** The real-host `DSH_E2E=1` foreground
   scenario expects `source="phronia"` in a text file under the temp project
   or dsh home. dsh 0.2.2 stores session logs compressed, and its continuable
   subagent may settle after the parent turn, so the grep-based assertion is
   unreliable. The published-version acceptance was performed manually and is
   recorded below; the harness needs to assert on the model output or
   decompress the session log and use the wait path.
3. **CI Python 3.9 infrastructure failure.** Pre-existing and unrelated:
   `actions/setup-python@v7` cannot find Python 3.9 on Ubuntu 26.04. The
   publish workflow does not depend on it and passed. Track/fix separately.
4. **Coordinator mode** remains intentionally unsupported: dsh subagents
   inherit the workspace, not a per-task worktree.

## Real-host acceptance (published 2612.2.3, dsh 0.2.2-rc.5, deepseek-flash)

- **Main context injection: pass.** The model received
  `<system-reminder source="phronia" digest="…">` with `<session-context>`,
  the host capability line (`phronia_wait=yes; subagent_background=foreground-only`),
  and the first-reply notice.
- **Admission deny: pass.** A planning task dispatch returned
  `Phronia dispatch denied [DISPATCH_TASK_NOT_IN_PROGRESS]` before spawn; no
  child was created, and the parent respected the denial.
- **Child context + role skill: pass.** The child saw Phronia session and
  workflow reminders and read `.dsh/skills/phronia-agent-implement/SKILL.md`
  (first heading `# Implement Agent`).
- **Wait: fail-closed.** The child settled before the parent waited; the
  catalog has no replay, so `phronia_wait` returned `aborted` on the 120s host
  timeout. It did not hang.
- Plugin evidence: `@phronia/dsh` 2612.2.3, adapter `dsh@v2`, harness
  `0.2.2-rc.5`, sessionStart/workflowState/subagentContext/shellIdentity/
  dispatchAdmission(block)/wait/commands all true, background
  `foreground-only`.

## Pending manual actions

1. Install into the profiles you actually use:
   `phronia dsh install --profile web` (and headless/tui/desktop as needed).
   The dedicated test profile `phronia-e2e` already has published
   `@phronia/dsh@2612.2.3`.
2. Optionally run the full clean-project migration runbook
   (`phronia init --dsh`, install per profile, `phronia doctor --platform dsh`,
   one task) beyond the fixture-level checks above.
3. Optionally fix the E2E harness marker/lifecycle follow-up and the
   pre-existing `setup-python` 3.9 CI failure.

## Acceptance checklist

| ID | Status |
| --- | --- |
| AC1 project assets | pass |
| AC2 no-plugin doctor baseline | pass |
| AC3 plugin evidence + feature availability | pass on real dsh 0.2.2-rc.5 |
| AC4 denied dispatch / no silent success | pass on real dsh; hard deny, no child |
| AC5 adapter shards / unknown fail-closed | pass |
| AC6 publish/lockstep + install/status/update/uninstall | pass; `2612.2.3` published |
| AC7 init never writes profile | pass |
| AC8 full test suite / no regression | pass |
| AC9 invariants enforced by tests | pass |
| AC10 migration runbook | guide published to `phronia/docs`; fixture-level main/admission/child checks pass; full clean-project run is optional |

## Review entry points

- Released `main`: `51906476` (`v2612.2.1`).
- Phase branches remain available for reference:
  `phronia/dsh-native-subagent-baseline` (`6b7d5735`),
  `phronia/dsh-host-plugin-foundation` (`e4b7a047`),
  `phronia/dsh-host-plugin-subagent-wait-commands` (`06f3ea95`),
  `phronia/dsh-version-matrix-and-docs` (`51ae6f86`).
- Final worktree:
  `.phronia-workspace/dsh-version-matrix-and-docs`.
- Task artifacts: this directory (`prd.md`, `design.md`, `implement.md`,
  `research/`).
- Child task dirs: `12-02-dsh-native-subagent-baseline`,
  `12-02-dsh-host-plugin-foundation`,
  `12-02-dsh-host-plugin-subagent-wait-commands`,
  `12-02-dsh-version-matrix-and-docs`.
