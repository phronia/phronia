# Implement: dsh terminal dispatch handle and settlement ledger

## Preconditions

- Parent task `12-02-dsh-parity` accepted and released 2612.2.3.
- Read PRD, design, ADR-0016, parent design, and the dsh host surface research.
- dsh 0.2.2-rc.5 and PhantomQoder `deepseek-flash` are available locally.
- Start only after this design is reviewed.

## Worktree

Base: `main` at `f7e95c18` (or the current released main).

```bash
phronia task workspace ensure .phronia/tasks/12-03-dsh-terminal-dispatch --copy-task --json
```

Run `pnpm install --frozen-lockfile` in the worktree.

## Phase 0 — Host API proof (gate)

- [ ] Inspect `@deepseek-ai/dsh-subagent`, `dsh-tool-subagent`, `dsh-agent`,
  `dsh-session-projection` in the installed 0.2.2-rc.5.
- [ ] Determine:
  - the public activation/start method and return shape;
  - how to get the child id/name from the native `subagent` tool;
  - the parent `subagent/catalog` name -> id mapping;
  - `subagent/end` fields and whether a settlement is replayable.
- [ ] Choose the dispatch path:
  1. public `ctx.subagents` start returning `childId/name/result`;
  2. native-tool execution + parent catalog id resolution;
  3. blocker if no path proves a child id.
- [ ] Record the choice in code comments and the ADR; do not guess.

## Phase 1 — Dispatch and ledger

- [ ] `ledger.ts`: `SettlementLedger` with dispatch record, end record,
  id/name lookup, parent scoping, LRU, clear.
- [ ] `index.ts`: register the global `subagent/end` ledger listener before any
  dispatch; expose the ledger to dispatch/wait; unload cleanup.
- [ ] `dispatch.ts`: `phronia_dispatch` tool with the official definition shape
  (`parameters`, `output.schema`, `output.render`, `execute`).
- [ ] Dispatch flow: role normalize -> `phronia context --event
  subagent-spawn` -> deny returns a model-visible result with no child ->
  allow starts the child -> record dispatch -> return `{childId,name,state}`.
- [ ] Child prompt: `Active task:` first line, exact role skill, user prompt;
  attach context once (dispatch or child first step, dedupe).
- [ ] Native `subagent` fallback: keep `tools/pre-execute` admission and child
  first-step context.

## Phase 2 — Wait rewrite

- [ ] `wait.ts`: resolve by id first, then name; check the ledger; return a
  recorded settlement immediately (including late calls).
- [ ] Live `subagent/end` path for a running child; parent filter.
- [ ] Unknown child -> fail closed `unknown` with a reason; no hang.
- [ ] Keep the host `timeoutMs` as a last-resort guard; no polling/sleep.
- [ ] Tests: dispatch success/deny, late wait completed, non-success states,
  cross-parent, unknown, unload.

## Phase 3 — Workflow, evidence, docs

- [ ] dsh sub-agent block uses `phronia_dispatch` + `phronia_wait` with the
  returned child id; native `subagent` fallback when dispatch is absent.
- [ ] Capability line adds `phronia_dispatch=yes|no`.
- [ ] Evidence: dispatch registration event, `dispatch: true`, `wait: true`.
- [ ] Doctor explains the dispatch/wait fallback.
- [ ] ADR-0016, DSH.md, platform-integration, adapter-generations, platform
  map, docs-site migration guide.
- [ ] Regenerate `docs/platform-matrix.md` if the renderer output changes.

## Phase 4 — Real-host E2E

- [ ] Extend `packages/dsh-plugin/e2e`:
  - temp `HOME` + `DSH_HOME`;
  - `DSH_E2E_PLUGIN_SPEC` (published or local) and `DSH_E2E_PATCH`
    (PhantomQoder deepseek-flash);
  - assert on model/child output or decompressed session data; never a
    compressed-text grep.
- [ ] Scenario A: main context.
- [ ] Scenario B: planning-task dispatch denied before spawn.
- [ ] Scenario C: dispatch handle -> child context + role skill -> wait after
  settlement returns `completed` from the ledger.
- [ ] Scenario D: unknown child fail-closed, no hang.
- [ ] No polling/sleep; no network except the model endpoint.
- [ ] Run against the local build; the coordinator runs the published-version
  acceptance after release.

## Phase 5 — Release preparation

- [ ] `pnpm verify`, contract/parity/idempotence, release preflight.
- [ ] OMV `change_type=feature` only after coordinator acceptance.
- [ ] Release lockstep for core/cli/dsh; docs/spec/matrix consistency.
- [ ] Do not commit, push, publish, or archive from the implement sub-agent.

## Validation

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm --filter @phronia/dsh test
pnpm --filter @phronia/core test -- platform
pnpm --filter @phronia/cli test -- doctor
DSH_E2E=1 DSH_E2E_PLUGIN_SPEC=file:$PWD/packages/dsh-plugin \
  DSH_E2E_PATCH=/tmp/phronia-dsh-e2e-patch-published.yaml \
  pnpm --filter @phronia/dsh test:e2e
node packages/cli/dist/cli/index.js platforms --check
```

## Review gates

1. Host API proof: a real child id is obtained without text parsing.
2. Deny: no child; reason visible; native fallback still guarded.
3. Handle: one child; id/name stable; ledger records dispatch.
4. Late wait: returns the real terminal state, not the 120s timeout.
5. Unknown/cross-parent: fail closed; no hang.
6. E2E: real host scenarios pass; no compressed-transcript false pass.
7. Docs/evidence/doctor agree; no regression for other platforms.

## Rollback

Revert the child commit. Keep `phronia_dispatch` behind the capability/evidence
switch so a runtime without the tool falls back to the native `subagent` path.
The ledger and wait additions are additive.

## Definition of done

- PRD acceptance criteria checked.
- Design invariants enforced by tests.
- Real-host E2E evidence recorded.
- No TODO/FIXME; no commit/push/publish by the implement sub-agent.
