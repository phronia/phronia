# Design: dsh version matrix and docs (Phase 3)

Inherits the parent design `../12-02-dsh-parity/design.md` (sections 7-16).
This document records the Phase 3 deltas.

## 1. Scope and dependency

Depends on Phase 2 commit `06f3ea95`.

Phase 3 hardens the integration and makes it releasable:

- dsh adapter version matrix and contract fixtures.
- Real-host E2E harness, gated by `DSH_E2E`.
- Three-package release lockstep (`@phronia/core`, `@phronia/cli`,
  `@phronia/dsh`).
- Docs, spec, ADR, generated matrix, and ZCode-to-dsh migration guide.
- Final cross-child integration review.

No new feature surface. No coordinator mode.

## 2. Version matrix

Adapter shards (already in Phase 0):

| Adapter | Range | Evidence |
| --- | --- | --- |
| `dsh@v1` | `>=0.1.0-rc.6 <0.2.0` | plugin API 0.1.x |
| `dsh@v2` | `>=0.2.0-rc.1 <0.3.0` | plugin API 0.2.x; `run_in_background` removed at 0.2.1-alpha.2 |
| unverified | anything else | `unsupported`, no fallback |

Contract fixtures:

- `dsh@v1` and `dsh@v2` context replay for session-start, user-prompt,
  subagent-spawn, pre-shell.
- Handshake adapter mismatch -> `schema-drift`.
- Plugin `engines.dsh` must equal the union of adapter ranges.
- Unknown version -> no capability upgrade; doctor reason.

Background matrix:

- 0.1.x / 0.2.0.x -> `supported`.
- `>=0.2.1` -> `foreground-only` unless a verified native yield path is
  recorded; the matrix is data, not an `if` tree.
- Unknown -> `unknown`.

## 3. E2E harness

Add a real-host harness in `packages/dsh-plugin/test/e2e/` or `scripts/`:

- Requires `DSH_E2E=1`.
- Creates a temporary `DSH_HOME` and a temporary profile.
- Installs the local package with `dsh plugin --profile <p> add file:<abs>`.
- Runs a scripted `dsh --profile headless` session in a temporary project
  with `.phronia/`.
- Asserts:
  - session-start injection;
  - child role dispatch and first-step context;
  - admission deny (if the host supports it);
  - `phronia_wait` settlement on a no-op child;
  - no polling/sleep.
- If `dsh` is absent:
  - `DSH_E2E=1` alone -> skip with a printed reason;
  - `DSH_E2E_REQUIRED=1` -> fail, so CI can require it.
- Never run in the default `pnpm test`.
- No network by default; if the profile install needs a registry, use a local
  `file:` install.

Unit/fake-host tests remain the default. The E2E is evidence, not a
replacement.

## 4. Release lockstep

Extend the existing release plumbing to three packages:

- `packages/cli/scripts/release-preflight.js`:
  - read core/cli/dsh versions;
  - `check-versions` requires all three equal and the tag equal;
  - `publish-plan` includes `@phronia/dsh`;
  - `verify-packed-cli` remains CLI-only;
  - add a `verify-packed-dsh` if useful.
- `.github/workflows/publish.yml` publishes all three packages with the same
  dist-tag.
- `.omv/targets.toml` already has a dsh version target (Phase 1); verify it.
- Root `build`/`test`/`lint`/`typecheck` include the package (Phase 1).
- `engines.dsh` and adapter ranges are asserted equal by a test.
- The plugin package `files` includes `lib` and `cordis.patch.yml`; `lib` is
  built before pack.
- Do not publish from the Phase 3 sub-agent. Commit the plumbing; CI/publish
  remains an explicit final-approval action.

## 5. Docs and migration

Update in one change:

- `.phronia/spec/cli/backend/platform-integration.md`: dsh class-2 row, role
  skills, plugin surfaces, admission/context split.
- `.phronia/spec/cli/backend/adapter-generations.md`: dsh as the second
  adapter-axis example.
- `.phronia/spec/cli/backend/release-process.md`: three-package lockstep.
- `packages/cli/src/templates/common/bundled-skills/phronia-meta/references/platform-files/platform-map.md`
  and all dogfood copies.
- `docs/platform-matrix.md` regenerated.
- `docs/adr/0016-dsh-host-plugin.md`: accepted, with the final API split
  (pre-tool admission, child first-step context, `execute`/`output`).
- `docs-site` multi-platform page and a migration guide (submodule; commit
  the submodule first, then bump; do not push without approval).
- `marketplace` mirror remains Trellis-branded and is now the
  `phronia/marketplace` fork; no content change is required in this phase
  unless the mirror drifts.

Migration guide (ZCode -> dsh):

1. Keep `.zcode` and `.phronia`; run `phronia init --dsh`.
2. `phronia dsh install --profile web` (repeat for headless/tui/desktop as
   used).
3. Restart dsh; `phronia doctor --platform dsh` must show plugin evidence.
4. Run one low-risk task; verify session start, payload dispatch, admission,
   wait.
5. Remove `.zcode` when ready; project uninstall never removes a profile
   plugin.
6. Rollback: `phronia dsh uninstall --profile <p>`; dsh falls back to
   foreground/pull.

## 6. Final integration

- Parent acceptance criteria checked one by one.
- `pnpm verify`, `pnpm test:contract`, `pnpm test:parity`,
  `pnpm test:idempotence`, `platforms --check`.
- Release preflight three-package check.
- No TODO/FIXME without a linked task.
- Matrix/spec/docs agree with the code.
- `.gitmodules` and the marketplace pointer are a separate main-repo commit
  (already prepared); do not fold submodule content into a package commit.
- No push, no npm publish, no submodule push in this phase.

## 7. Failure and degradation

| Failure | Behavior |
| --- | --- |
| dsh binary absent | E2E skips with reason; `DSH_E2E_REQUIRED=1` fails |
| version outside shards | `unsupported`; no capability upgrade |
| plugin engine mismatch | install/doctor refuses or reports unsupported |
| release version mismatch | preflight fails before tag/publish |
| submodule pointer mismatch | final integration reports; no silent bump |

## 8. Exit criteria

- Adapter/plugin version mismatch is visible and fail-closed.
- E2E harness exists and is gated; both background and foreground paths are
  covered when a host is available.
- Three packages are version-locked and publish-planned together.
- Docs/spec/matrix/migration are consistent.
- All parent acceptance criteria are checked.
- No push/publish performed.
