# Integration report: dsh parity

Date: 2026-12-02
Parent task: `12-02-dsh-parity`
Status: released as `2612.2.1`; final acceptance pending on a real dsh host and
the docs-site patch.

## Commit chain

The four child phases are a linear branch chain on top of `main` (`fc35d3e9`):

| Phase | Branch | Commit |
| --- | --- | --- |
| 0 | `phronia/dsh-native-subagent-baseline` | `6b7d5735` feat(dsh): add native subagent baseline and workflow routing |
| 1 | `phronia/dsh-host-plugin-foundation` | `e4b7a047` feat(dsh): add host plugin foundation and runtime evidence |
| 2 | `phronia/dsh-host-plugin-subagent-wait-commands` | `06f3ea95` feat(dsh): add subagent admission, wait, and commands |
| 3 | `phronia/dsh-version-matrix-and-docs` | `51ae6f86` feat(dsh): add version matrix, gated e2e, and release lockstep |

The chain was fast-forwarded into `main` and released:

- Merge/release commit: `51906476 chore(release): 2612.2.1`.
- Tag: `v2612.2.1`.
- GitHub Release: <https://github.com/phronia/phronia/releases/tag/v2612.2.1>.
- Publish run `46868003543`: success; npm `latest` for `@phronia/core`,
  `@phronia/cli`, and `@phronia/dsh` is `2612.2.1`.
- Marketplace fork pointer: `b13e9d50 chore(repo): point marketplace submodule
  at phronia fork` (pointer `62a77c9`), pushed with the release.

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

- `pnpm verify`: pass (CLI 2208, dsh 97, testing 31, core 986 + 1 pre-existing
  skip).
- `pnpm test:contract`, `pnpm test:parity`, `pnpm test:idempotence`: pass.
- `release-preflight check-versions`: core = cli = dsh `2611.11.1`.
- `release-preflight verify-packed-dsh`: `lib/` + `cordis.patch.yml` +
  `engines.dsh >=0.1.0-rc.6 <0.3.0`; no runtime deps/peers.
- `release-preflight publish-plan`: core/cli skip (already on npm); dsh
  publish.
- `platforms --check`: 22 platforms.

## Known gaps

1. **Real-host E2E not executed.** No `dsh` binary is on PATH. The harness is
   implemented and honest: `DSH_E2E=1` skips with a printed reason;
   `DSH_E2E_REQUIRED=1` fails. A machine with dsh 0.1.x and 0.2.x is needed to
   execute the real-host matrix and the migration runbook (AC10 / live
   admission/background verification).
2. **docs-site change is a patch.** It is saved at
   `research/docs-site-dsh.patch` and applies cleanly. The docs-site submodule
   still points at `mindfold-ai/docs`; the patch needs a Phronia-owned docs
   fork (or write access), a submodule commit + push, then a pointer bump.
3. **Marketplace fork pointer is done.** `.gitmodules` points at
   `https://github.com/phronia/marketplace.git`; the pointer is `62a77c9`
   (fork `main`), committed as `b13e9d50` and pushed.
4. **CI Python 3.9 infrastructure failure.** Pre-existing and unrelated:
   `actions/setup-python@v7` cannot find Python 3.9 on Ubuntu 26.04. The
   publish workflow does not depend on it and passed. Track/fix separately.
5. **Coordinator mode** remains intentionally unsupported: dsh subagents
   inherit the workspace, not a per-task worktree.

## Pending manual actions

1. Run the real-host E2E and migration runbook on a machine with dsh 0.1.x /
   0.2.x; this is the remaining live acceptance item (AC3/AC4/AC10).
2. Apply the docs-site patch in a Phronia docs fork, commit/push, then bump
   the docs-site pointer.
3. Optionally fix the pre-existing `setup-python` 3.9 CI failure.
4. Optionally commit the still-untracked `.phronia/tasks/12-02-*` task
   artifacts to `main` as a `chore(task)` commit; they are planning records,
   not part of the released artifact.

## Acceptance checklist

| ID | Status |
| --- | --- |
| AC1 project assets | pass |
| AC2 no-plugin doctor baseline | pass |
| AC3 plugin evidence + feature availability | pass in unit/fake-host; real host pending |
| AC4 denied dispatch / no silent success | pass in fake-host + documented API; live pending |
| AC5 adapter shards / unknown fail-closed | pass |
| AC6 publish/lockstep + install/status/update/uninstall | pass; `2612.2.1` published |
| AC7 init never writes profile | pass |
| AC8 full test suite / no regression | pass |
| AC9 invariants enforced by tests | pass |
| AC10 migration runbook | guide + patch ready; real-host run pending |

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
