# PRD: dsh terminal dispatch handle and settlement ledger

## Status

Planning. Follow-up to the released `12-02-dsh-parity` work (2612.2.3).

## Background

The 2612.2.3 real-host acceptance proved the dsh plugin can inject main
context, enforce dispatch admission, and push child context. One race remains:
the native `subagent` tool returns only a display name, the host `subagents`
service has no replayable settlement for that plain child, and `subagent/end`
is live-only. A parent that calls `phronia_wait` after the child settled can
only time out; it cannot read the real result. This blocks a ZCode-level
"dispatch then wait" workflow.

The long-term fix is to make Phronia own the dispatch handle and the
settlement record, instead of depending on host display names and live events.

## Goal

Implement a class-3-style dsh dispatch/wait surface:

1. `phronia_dispatch` starts a role child through the host subagent API, runs
   the same admission/context policy before spawn, and returns a stable child
   handle (`childId`, `name`).
2. A plugin-global settlement ledger records every child's terminal state from
   `subagent/end`, so a late `phronia_wait` can return the real result instead
   of timing out.
3. `phronia_wait` resolves by child id (and name when the host catalog makes it
   possible), checks the ledger first, then waits on a live event, and fails
   closed only when no settlement can be proven.
4. The workflow, evidence, doctor, E2E harness, and docs all use the same
   authority: a Phronia-owned dispatch handle, not a guessed display name.

## Users and scenarios

- A developer on dsh runs implement/check/research tasks and expects the same
  "dispatch, wait, continue" flow as ZCode.
- A parent session dispatches a child, does independent work, then waits after
  the child has already finished; it must receive the child's real terminal
  state and report path.
- A policy violation (planning task, wrong child, cross-task) must be denied
  before any child is created.
- A host without the dispatch API must still fall back to the native `subagent`
  tool with the existing admission guard and child pre-step context, and must
  not claim a handle it cannot prove.

## Requirements

### R1. `phronia_dispatch` tool

- Input: `role` (`implement|check|research`), `task_ref?`, `prompt`, `name?`,
  optional `background` only when the host exposes it.
- Build the child instruction with `Active task: <path>` as the first line and
  the exact role skill name (`phronia-agent-<role>`).
- Run `phronia context --event subagent-spawn` with the parent session and task
  ref before spawn. A deny returns a model-visible denial and starts no child.
- Start the child through the host's public subagent/activation API, not by
  parsing display text. Return `{childId, name, state:"started"}`.
- Attach the context at dispatch and/or child first step; dedupe by marker so
  the child sees one context message.
- Record the child id/name mapping in the settlement ledger immediately.

### R2. Settlement ledger

- A plugin-global `SettlementLedger` registered in `apply` before any dispatch.
- Subscribe once to `subagent/end`; record child id, parent session id, name
  when available, terminal state (`completed|failed|aborted|refused|max-tokens|unknown`),
  reason/report path, and timestamp.
- Bounded (LRU) memory; no prompt/task text.
- `get({id?|name?, parentSessionId?})` returns a recorded settlement if one
  exists; names never cross parent sessions.

### R3. `phronia_wait` rewrite

- Accept `subagent_id` (child session id) or `name`; prefer the id.
- Check the ledger first; if a settlement is recorded, return it immediately
  even when the child settled before the call.
- Otherwise subscribe to the live `subagent/end` and return on the direct
  child's settlement.
- If the child cannot be resolved and no settlement exists, fail closed with a
  clear reason. The existing host `timeoutMs` remains the last-resort guard; it
  must not be the primary path.
- No polling, sleep, `job_output`, or repeated `list_agents`.

### R4. Workflow

- dsh sub-agent block uses `phronia_dispatch` for implement/check/research and
  then `phronia_wait` with the returned child id when dependent work is done.
- Native `subagent` remains the fallback when the dispatch tool is absent; the
  existing `tools/pre-execute` admission guard stays for that path.
- The host capability line reports `phronia_dispatch=yes|no` and
  `phronia_wait=yes|no`.
- The no-polling/no-sleep rule remains explicit.

### R5. Evidence and doctor

- Handshake events include the dispatch tool registration and the settlement
  listener; capabilities add `dispatch: true` and keep `wait: true`.
- `doctor` explains a missing dispatch/wait capability and the fallback.
- No static matrix mutation; runtime evidence only.

### R6. Host API and version matrix

- Verify the public dsh 0.2.x subagent activation API and the native
  `subagent` tool result from the installed source. Prefer the public service;
  if the service cannot start a child, use `ctx.tools.execute` to call the
  native subagent tool and resolve the child id from the parent catalog.
- Do not shell out, parse free-form text, or guess a child id.
- `dsh@v1`/`dsh@v2` behavior stays explicit; unknown versions and unknown
  dispatch APIs fail closed to the native `subagent` fallback.

### R7. Real-host E2E

- Use the published/local plugin in a temporary `HOME` + `DSH_HOME` profile and
  the PhantomQoder `deepseek-flash` model patch.
- Assert:
  1. main context injection;
  2. planning-task dispatch denied before spawn;
  3. dispatch returns a child handle;
  4. child sees context and reads the role skill;
  5. a wait called after the child settles returns `completed` from the ledger,
     not a timeout;
  6. no polling/sleep.
- The harness must assert on the model/child output or decompressed session
  data, not a compressed transcript grep that can false-pass.

### R8. Docs and release

- ADR-0016 records the class-3 dispatch/ledger decision and the native fallback.
- DSH.md, platform-integration, adapter-generations, platform map, and the
  ZCode → dsh migration guide describe `phronia_dispatch`/`phronia_wait`.
- Release lockstep for core/cli/dsh; the coordinator performs the release after
  acceptance. The implement sub-agent does not publish.

### R9. Non-functional

- No duplicate context logic; the dispatch tool calls the project CLI.
- No silent no-op; every fallback has a diagnostic and evidence value.
- No new runtime dependencies; local structural types for the host API.
- No regression for the existing dsh context/admission or other platforms.
- Tests for dispatch success/deny, late wait, unknown child, cross-parent,
  non-success terminal states, and unload.

## Non-goals

- Coordinator mode / per-task worktrees (dsh subagents inherit workspace).
- Full dsh 0.1.x live matrix (fixtures/shards only unless a host is available).
- A web settings panel.
- Rewriting native `subagent` arguments.

## Acceptance criteria

- [ ] AC1: `phronia_dispatch` returns a stable child id/name and starts exactly
      one child for an `in_progress` task.
- [ ] AC2: A planning-task or cross-task dispatch is denied before spawn with
      `DISPATCH_TASK_NOT_IN_PROGRESS` / the policy code; no child exists.
- [ ] AC3: The child sees the Phronia context and can read
      `.dsh/skills/phronia-agent-<role>/SKILL.md`.
- [ ] AC4: A `phronia_wait` call made after the child settled returns
      `completed` (or the real non-success reason) from the ledger; it does not
      wait for the 120s timeout.
- [ ] AC5: Unknown/cross-parent children fail closed with a reason; no hang and
      no false success.
- [ ] AC6: The workflow uses `phronia_dispatch` + `phronia_wait`; native
      `subagent` fallback still works with the existing admission guard.
- [ ] AC7: Evidence/doctor report dispatch/wait/failed fallback accurately.
- [ ] AC8: Real-host E2E passes on dsh 0.2.2-rc.5 with deepseek-flash; no
      polling/sleep; no compressed-transcript false pass.
- [ ] AC9: `pnpm verify`, contract/parity/idempotence, release preflight pass;
      no regression for the other platforms.
- [ ] AC10: Docs/ADR/migration guide updated; release lockstep prepared (not
      published by the sub-agent).

## Success metrics

- Late wait returns the real terminal state with no 120s timeout.
- A dispatch always has a child id; the parent never guesses a display name.
- The dsh workflow reads like the ZCode dispatch/wait flow.

## Risks

- The host subagent service may not expose a public start method; the fallback
  must resolve the child id from the parent catalog without text parsing.
- The native `subagent` tool result may omit the child id; the dispatch tool
  must not depend on it.
- dsh 0.2.x API drift; version shards and fail-closed behavior.
- The model may still call native `subagent` directly; the workflow and
  admission guard must make that safe and visible.

## Dependencies

- Released 2612.2.3.
- `@phronia/dsh` 2612.2.3 source, core context/evidence, dsh 0.2.2-rc.5
  installed locally, PhantomQoder `deepseek-flash` endpoint.
- Parent design: `.phronia/tasks/12-02-dsh-parity/design.md` and ADR-0016.
