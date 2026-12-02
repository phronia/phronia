# Implement: dsh version matrix and docs (Phase 3)

## Preconditions

- Phase 2 committed as `06f3ea95`.
- Child PRD and design accepted.
- `implement.jsonl` / `check.jsonl` curated.
- Start only after Phase 2 integration review.

## Worktree

Base: `phronia/dsh-host-plugin-subagent-wait-commands`.

```bash
phronia task workspace ensure .phronia/tasks/12-02-dsh-version-matrix-and-docs \
  --base phronia/dsh-host-plugin-subagent-wait-commands --copy-task --json
```

Run `pnpm install --frozen-lockfile` in the new worktree.

## Ordered checklist

### A. Version matrix and fixtures

- [ ] Add `dsh@v1` / `dsh@v2` context replay fixtures (session-start,
      user-prompt, subagent-spawn, pre-shell).
- [ ] Assert `engines.dsh` equals the adapter range union.
- [ ] Handshake adapter mismatch -> `schema-drift`.
- [ ] Unknown version -> `unsupported`, no capability upgrade.
- [ ] Background matrix is data-driven; 0.1.x/0.2.0.x supported, >=0.2.1
      foreground-only unless a verified yield path exists, unknown -> unknown.

### B. E2E harness

- [ ] Add a gated `test:e2e` script/harness.
- [ ] Use a temp `DSH_HOME` and profile; install with `file:<abs>`.
- [ ] Scripted headless session in a temp `.phronia` project.
- [ ] Assert session-start injection, child first-step context, admission,
      wait settlement.
- [ ] `DSH_E2E=1` skips with a printed reason when dsh is absent;
      `DSH_E2E_REQUIRED=1` fails.
- [ ] No network by default; no polling/sleep.
- [ ] Run it if a dsh binary is available; otherwise report the exact gap.

### C. Release lockstep

- [ ] `release-preflight.js` reads and checks core/cli/dsh.
- [ ] `publish-plan` includes `@phronia/dsh`.
- [ ] `.github/workflows/publish.yml` publishes all three.
- [ ] `.omv/targets.toml` dsh version target verified.
- [ ] Root build/test/lint/typecheck include the package.
- [ ] Packed dsh package includes `lib` and `cordis.patch.yml`.
- [ ] Do not publish.

### D. Docs and migration

- [ ] `platform-integration.md`, `adapter-generations.md`,
      `release-process.md` updated.
- [ ] Platform map template + five dogfood copies synced; regenerate
      `docs/platform-matrix.md`.
- [ ] ADR-0016 accepted with the final API split.
- [ ] `docs-site` multi-platform page and migration guide (submodule; commit
      submodule first, bump pointer; do not push).
- [ ] ZCode -> dsh runbook executed on a clean project; rollback verified.

### E. Final integration

- [ ] Check every parent acceptance criterion.
- [ ] `pnpm verify`, `pnpm test:contract`, `pnpm test:parity`,
      `pnpm test:idempotence`.
- [ ] `node packages/cli/dist/cli/index.js platforms --check`.
- [ ] Release preflight three-package check.
- [ ] No TODO/FIXME without a linked task.
- [ ] Report the `.gitmodules` / marketplace pointer pending main-repo commit.
- [ ] No push, no npm publish, no submodule push.

## Validation

```bash
pnpm install --frozen-lockfile
pnpm verify
pnpm test:contract
pnpm test:parity
pnpm test:idempotence
pnpm --filter @phronia/dsh test
DSH_E2E=1 pnpm --filter @phronia/dsh test:e2e
node packages/cli/scripts/release-preflight.js check-versions
node packages/cli/scripts/release-preflight.js publish-plan
node packages/cli/dist/cli/index.js platforms --check
```

## Review gates

1. Version matrix and engine ranges agree; unknown fails closed.
2. E2E is gated, honest about a missing host, and covers both dispatch paths
   when available.
3. Three-package release preflight passes; no publish.
4. Docs/spec/matrix/migration consistent; dogfood idempotent.
5. Parent acceptance criteria all checked.
6. No push/publish/submodule push.

## Rollback

Revert the child commit. Phase 0-2 remain valid. Release plumbing reverts to
the two-package behavior; no published artifact changes.

## Definition of done

- Child PRD/design acceptance criteria checked.
- Parent design invariants 1-12 hold.
- No TODO/FIXME.
- Final integration report includes the exact pending user approvals.
