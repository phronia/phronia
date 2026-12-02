# Implement: dsh host plugin subagent wait commands (Phase 2)

## Preconditions

- Phase 1 committed as `e4b7a047`.
- Child PRD and design accepted.
- `implement.jsonl` / `check.jsonl` curated.
- Start only after Phase 1 integration review.

## Worktree

Base: `phronia/dsh-host-plugin-foundation`.

```bash
phronia task workspace ensure .phronia/tasks/12-02-dsh-host-plugin-subagent-wait-commands \
  --base phronia/dsh-host-plugin-foundation --copy-task --json
```

Run `pnpm install --frozen-lockfile` in the new worktree.

## Ordered checklist

### A. Host service shapes

- [ ] Extend `packages/dsh-plugin/src/index.ts` with optional `tools`,
      `commands`, and subagent settlement service types.
- [ ] Declare the standard services in `inject`; a profile without one leaves the plugin pending.
- [ ] One diagnostic per absent surface; record evidence false.
- [ ] Add dispose coverage for every registration.

### B. Dispatch pre-execute

- [ ] Add `src/subagent.ts`.
- [ ] Normalize role from prompt/args (`phronia-agent-*`, legacy
      `trellis-agent-*`).
- [ ] Parse `Active task:`.
- [ ] Call `phronia context --event subagent-spawn` with the parent session,
      role, prompt, task ref, and `allowSingleSessionFallback:false`.
- [ ] Pre-tool returns `allow | deny | ask | cancel`; no `accept`, no
      `additionalContexts`.
- [ ] Cache the evaluated plan by role + task; child first step injects it.
- [ ] Prompt mutation is a diagnostic; never attach or rewrite arguments.
- [ ] Test: accept, deny, ask, downgrade, bridge failure -> `next()`.

### C. Admission proof

- [ ] Fake host test: denied dispatch does not create a child.
- [ ] Evidence `dispatchAdmission` is `block` only after the proof; otherwise
      `ask`/`inject`.
- [ ] Add the proof to the check manifest.

### D. Child-side fallback

- [ ] Detect subagent-origin sessions in `agent/pre-step`.
- [ ] Call `subagent-spawn` when the dispatch marker/digest is absent.
- [ ] Dedupe against the dispatch injection.
- [ ] Never inject child context into the main session.

### E. Wait tool

- [ ] Add `src/wait.ts`; register `phronia_wait` only with settlement support.
- [ ] Resolve child name/session id; ignore other parents.
- [ ] Return completed/failed/aborted/refused/max-tokens/unknown; include the
      reason and report path when available.
- [ ] Abort/dispose listeners on cancellation and unload.
- [ ] No polling, sleep, job_output, or repeated list calls.
- [ ] Test every terminal state and cancellation.

### F. Commands

- [ ] Add `src/commands.ts`; register only when `ctx.commands` exists.
- [ ] `/phronia-status`: active task + git status, read-only.
- [ ] `/phronia-finish`: read-only checklist; do not clear the active task.
- [ ] `/phronia-doctor`: `--check` read-only; `--fix` project template drift
      only; never write the profile.
- [ ] `recordInput:false`; reject unexpected input/attachments.
- [ ] Test registration, no model message, scope.

### G. Background/foreground evidence

- [ ] Add the version matrix to `compat.ts`.
- [ ] Evidence `subagentBackground: supported|foreground-only|unknown`.
- [ ] Add the capability line to the injected session context.
- [ ] Update the workflow dsh sub-agent block to use the flags.
- [ ] Never poll or leave a background child without a wait path.

### H. Evidence, doctor, docs

- [ ] Add `tools/pre-execute`, `subagent/end`, `commands` to evidence events.
- [ ] Set capabilities from actual registrations.
- [ ] Doctor reports wait/commands/admission/background.
- [ ] Update DSH.md, ADR-0016, platform-integration, platform-map.
- [ ] Regenerate `docs/platform-matrix.md` if the renderer output changes.

## Validation

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm --filter @phronia/dsh test
pnpm --filter @phronia/core test -- platform
pnpm --filter @phronia/cli test -- doctor
pnpm --filter @phronia/cli test -- dsh
DSH_E2E=1 pnpm --filter @phronia/dsh test:e2e
node packages/cli/dist/cli/index.js platforms --check
```

## Review gates

1. Service-absent profiles still load and lose only the absent capability.
2. Denied dispatch proof: no child; reason visible.
3. Context attached once, deduped on the child.
4. Wait fail-closed on every non-success reason; no polling.
5. Background/foreground follows evidence; no unsafe background child.
6. Commands are read-only/scope-bound and do not pollute model history.
7. No regression for Phase 1 or other platforms.

## Rollback

Disable the plugin or revert the child commit. Phase 1 injection and Phase 0
assets remain valid.

## Definition of done

- Child PRD/design acceptance criteria checked.
- Parent invariants 1-12 hold.
- Coordinator remains explicitly unsupported.
- No TODO/FIXME.
