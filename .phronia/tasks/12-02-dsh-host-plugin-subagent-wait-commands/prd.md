# PRD: dsh host plugin subagent wait commands

## Goal

Phase 2 of `12-02-dsh-parity`. Attach task context before a sub-agent runs,
enforce dispatch admission, add event-driven child settlement waiting, and
surface utility commands so dsh matches ZCode on every row except coordinator.

## Dependencies

Requires `12-02-dsh-host-plugin-foundation` (Phase 1).

## Scope

- `tools/pre-execute` for dsh's subagent tool: admission only
  (`allow` / `deny` / `ask` / `cancel`); no context attachment or prompt
  rewriting.
- Child-side `agent/pre-step` primary injection.
- `phronia_wait` over `subagent/end`, fail-closed.
- `/phronia-status`, `/phronia-finish`, `/phronia-doctor`.
- Background/foreground dispatch rendering based on evidence.
- Admission verification test.

## Requirements

- Parse `Active task:` and the role from the dispatch prompt/args. The child
  loads exactly one role skill.
- Call `phronia context --event subagent-spawn` with the parent session id and
  `allowSingleSessionFallback: false`; pre-tool returns allow/deny/ask, and the
  child's first `agent/pre-step` injects the blocks.
- Never claim prompt rewriting. A `set-prompt`/`prepend-prompt` mutation is a
  diagnostic; context is pushed at the child's first step.
- A deny is a real block or an approval request. `hookPolicy` becomes `block`
  in evidence only after a test proves the child is not created.
- `phronia_wait` accepts a child name or session id, waits for the direct
  child's `subagent/end`, and returns the resolved id, terminal state, and
  report path. Fail closed on error/aborted/refusal/max-tokens/unknown.
- No polling, sleep, job_output, or repeated list calls.
- Evidence includes `subagentBackground: supported | foreground-only |
  unknown`. The workflow uses the concrete flag.
- Commands are read-only where stated, set `recordInput: false`, and reject
  unexpected attachments.

## Acceptance criteria

- [ ] A policy-denied dispatch does not create a child; the model sees the
      reason and next steps.
- [ ] A successful dispatch delivers the task context at the child's first
      step exactly once; the dispatch path does not duplicate it.
- [ ] `phronia_wait` settles on the native event and fails closed on
      non-success reasons.
- [ ] Background + wait is used only when the host supports it; otherwise the
      workflow dispatches foreground.
- [ ] `DSH_E2E=1` covers at least one host where `run_in_background` exists and
      one where it was removed.
- [ ] Commands are registered and do not pollute model history.
- [ ] ZCode parity rows are green except coordinator.

## Out of scope

- Coordinator mode / per-task worktrees.
- A web settings panel.
- Rewriting sub-agent arguments.

## Reference

Parent design sections 5.2-5.5, 5.8, 6.2, 6.4, 7-8, 15-17. Parent execution
plan Phase 2.
