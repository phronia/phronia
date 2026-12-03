# Review: dsh terminal dispatch and settlement ledger

## Status

Implemented and released as `2612.3.1`. Published-version real-host acceptance
passed on dsh `0.2.2-rc.5` with PhantomQoder `deepseek-flash`.

## Host API proof

The implementation chose the public activation API, not text parsing:

- `ctx.subagents.startActivation(spec)` is public in dsh 0.2.2-rc.5 and returns
  `SubagentActivation { childId, name, messageId?, result, dispose() }`.
- The native `subagent` tool returns only `{ kind, name }`; it does not expose a
  child id and is never used to synthesize a handle.
- `subagent/end` carries `SubagentRunEndInfo { id, parentSessionId, stopReason,
  ... }`; `stopReason` is `completed | aborted | error | max-tokens | refusal`.
- The parent catalog maps id/name (`ctx.subagents.listDescendants`) and is used
  once for name/unknown resolution, never for polling.
- A host without `startActivation` fails closed: `phronia_dispatch` is not
  registered, the native `subagent` fallback keeps the pre-execute admission
  guard, and evidence reports `dispatch: false`.

## Implementation

- `packages/dsh-plugin/src/dispatch.ts`: `phronia_dispatch`; policy first,
  stable `{childId, name, state:"started"}`; deny starts no child.
- `packages/dsh-plugin/src/ledger.ts`: plugin-global `subagent/end` recorder,
  id/name lookup, parent scoping, LRU, no prompt/task text.
- `packages/dsh-plugin/src/wait.ts`: ledger first (late calls return the real
  terminal state), then live `subagent/end`; unknown/cross-parent fail closed;
  host timeout is only a last resort.
- `packages/dsh-plugin/src/index.ts`: ledger registered before dispatch;
  `dispatch` capability/evidence; wait receives the ledger.
- Core evidence, doctor, workflow, DSH.md, platform map, ADR-0016, docs-site
  migration guide.
- E2E scenarios: main context, planning deny, dispatch handle + child context
  + role skill, late wait from the ledger, unknown child fail-closed.

## Verification

- `pnpm verify`: pass
  - core 988 passed, 1 skipped
  - cli 2208 passed
  - dsh 125 passed
  - testing 31 passed
- `pnpm --filter @phronia/dsh test`: 125 passed.
- Real host E2E (local feature commit and published `@phronia/dsh@2612.3.1`):
  - main context reminder found;
  - planning dispatch denied (`DISPATCH_TASK_NOT_IN_PROGRESS`), no started child;
  - dispatch returned a real child id (e.g. `38cf581c-...`);
  - child first-step context marker and role-skill heading found;
  - **late wait returned `"state":"completed"` with `"source":"ledger"`**, no
    timeout;
  - unknown child failed closed with a reason;
  - no polling/sleep/job_output constructs.
- `platforms --check`: 22 platforms.
- Release `2612.3.1`: npm latest for core/cli/dsh; GitHub Release
  <https://github.com/phronia/phronia/releases/tag/v2612.3.1>; publish workflow
  success.
- docs-site: `phronia/docs` commit `11a935a` (dispatch/wait guidance), pointer
  included in the release.

## Remaining

- Coordinator mode remains intentionally unsupported (dsh subagents inherit the
  workspace).
- Full clean-project migration runbook (init/install/doctor/task) is optional;
  the fixture-level published E2E covers the dispatch/wait/context/admission
  paths.
- dsh 0.1.x, desktop, and tui are not live-tested; fixtures/shards only.
- The pre-existing `setup-python` 3.9 CI failure is unrelated; publish passes.
- Install into the profiles actually used:
  `phronia dsh update --profile web` (and headless/tui/desktop). The test
  profile `phronia-e2e` already has `@phronia/dsh@2612.3.1`.
