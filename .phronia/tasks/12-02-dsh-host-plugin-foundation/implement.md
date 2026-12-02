# Implement: dsh host plugin foundation (Phase 1)

## Preconditions

- Phase 0 committed on `phronia/dsh-native-subagent-baseline` (`6b7d5735`).
- Child PRD and design accepted.
- `implement.jsonl` / `check.jsonl` curated.
- Start this child only after Phase 0 integration review.

## Worktree

Base: `phronia/dsh-native-subagent-baseline`.

```bash
phronia task workspace ensure .phronia/tasks/12-02-dsh-host-plugin-foundation \
  --base phronia/dsh-native-subagent-baseline --copy-task --json
```

Run `pnpm install --frozen-lockfile` in the new worktree before building.

## Ordered checklist

### A. Package skeleton

- [ ] `packages/dsh-plugin/package.json` (`@phronia/dsh`, ESM, files,
      `dsh.bundle.patch`, `engines.dsh`, optional peers, no runtime deps).
- [ ] `cordis.patch.yml` insert row.
- [ ] `tsconfig.json`; build to `lib/`.
- [ ] Root `build` / `test` / `lint` / `typecheck` include the package.
- [ ] OMV target for `packages/dsh-plugin/package.json`.
- [ ] `pnpm install --frozen-lockfile` updates the lockfile if the package is
      added to the workspace (it is covered by `packages/*`).

### B. Plugin lifecycle and config

- [ ] `src/config.ts`: enabled, project-root markers, max bytes, skip keyword,
      CLI override.
- [ ] `src/compat.ts`: dsh API/version matrix; evidence event names.
- [ ] `src/index.ts`: `apply(ctx, config)`, optional service checks, effects,
      teardown.
- [ ] Do not require `commands`/`tools`/`subagents` in Phase 1.

### C. Context bridge

- [ ] Resolve project root (nearest `.phronia`).
- [ ] Resolve CLI (`PHRONIA_CLI_PATH`, project bin, PATH).
- [ ] Build `ContextRequest` v1; spawn `phronia context --json --input -`
      with `execFile`, scrubbed env, timeout, abort signal.
- [ ] Parse and validate `schemaVersion`; one diagnostic on failure.
- [ ] Cache per session/turn; no spawn when state is unchanged.

### D. Injection

- [ ] `agent/pre-step`: step 1 -> session-start, later -> user-prompt.
- [ ] Render blocks as `<system-reminder>` messages with a digest.
- [ ] Dedupe; replace stale; re-inject after compaction.
- [ ] Use `sessionProjections` when present; degrade to digest-only.
- [ ] Do not inject into subagent sessions in Phase 1.

### E. Shell identity

- [ ] `shellEnv.register` emits `DSH_PHRONIA_CONTEXT_ID`.
- [ ] Sanitize/hash; empty id -> no contribution.
- [ ] Core precedence already implemented in Phase 0; add an integration test.

### F. Handshake and core overlay

- [ ] Atomic writer for `.phronia/.runtime/harness/dsh.plugin.json`.
- [ ] Schema: plugin id/version/apiVersion/contextSchemaVersion, events,
      capabilities, harness version, timestamp. No prompt/task text.
- [ ] Core `RuntimeHostEvidence` reader.
- [ ] `resolveCapabilities(platform, adapterId, evidence?)`.
- [ ] `featureStatus` accepts evidence; reasons name the missing plugin event.
- [ ] `doctor` reports plugin state, age, schema drift, features.

### G. CLI lifecycle

- [ ] `phronia dsh install --profile ... [--dry-run] [--force]`.
- [ ] `phronia dsh status [--json]`.
- [ ] `phronia init --dsh` prints install guidance;
      `--with-dsh-plugin` opt-in.
- [ ] No profile writes from init; idempotent install.
- [ ] Tests for dry-run, idempotence, and no-profile-write.

### H. Docs and spec

- [ ] ADR for profile-scoped plugin + runtime evidence.
- [ ] `.dsh/DSH.md` plugin column updated.
- [ ] `platform-map.md` two-mode table.
- [ ] `docs/platform-matrix.md` regenerated.
- [ ] `platform-integration.md` and `adapter-generations.md` updated.

## Validation

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm --filter @phronia/dsh test
pnpm --filter @phronia/core test -- platform
pnpm --filter @phronia/cli test -- doctor
pnpm --filter @phronia/cli test -- dsh
node packages/cli/dist/cli/index.js doctor --platform dsh --json
node packages/cli/dist/cli/index.js platforms --check
```

## Review gates

1. No runtime dependency; package layout and manifest valid.
2. Injection lands once, dedupes, re-injects after compaction, degrades cleanly.
3. Handshake schema and atomic write; no prompt text.
4. Doctor shows plugin absent/present/schema-drift with reasons.
5. Init writes no profile; install is explicit and idempotent.
6. No regression for the 21 other platforms.

## Rollback

Uninstall the plugin from the profile; delete the evidence file; revert the
child commit. Phase 0 project assets remain valid.

## Definition of done

- Child PRD/design acceptance criteria checked.
- No TODO/FIXME.
- Parent invariants 1-12 hold.
- No tools/subagent admission/wait/commands in this phase.
