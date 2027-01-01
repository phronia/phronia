# Fix dsh pre-step payload mutation and UserMessage contract

## Goal

Make `@phronia/dsh` obey the DeepSeek Harness `agent/pre-step` waterfall
contract: treat the event payload as read-only input and deliver every
model-visible Phronia context message exclusively through the
`PreStepDecision.messages` returned from the listener, using the complete
identified `UserMessage` shape. This removes the standard-preset turn crash
reported in `/private/tmp/phronia-dsh-kind-bug/REPORT.md` and makes the
boundary between context planning, message construction, and host delivery
explicit and testable.

## Context

- Reported on `@phronia/dsh@2612.31.1` with DSH Desktop/Web `0.4.0-rc.2`
  (standard agent preset). A turn fails before the model request with
  `Cannot read properties of undefined (reading 'kind')`
  (`turn/end` reason `{kind:"error", error:{code:"UNKNOWN"}}`).
- Root cause: `applyPhroniaMessage()` inserts a bare
  `{ role: "user", content }` object into `payload.messages` (or the inbox
  API) before `next()`. It has no `id` and no `source`; downstream built-in
  listeners (`dsh-tool-skill`, `dsh-agent-instructions`) read
  `message.source.kind` and throw.
- The same listeners already return `injectPhroniaDecision(...)` with a proper
  `phroniaMessage()` message through `PreStepDecision.messages`, which is the
  documented delivery channel; payload mutation is redundant and ignored for
  delivery.

## Requirements

1. **Read-only payload.** `@phronia/dsh` must never write to the
   `agent/pre-step` payload on any path, including `payload.messages`
   replacement, array mutation, or `payload.inbox` calls.
2. **Single delivery channel.** Model-visible context is delivered only through
   `PreStepDecision.messages`, for both the main-session pre-step and the
   subagent child first-step pre-step.
3. **Single message constructor.** Every injected message comes from
   `phroniaMessage()` and has a unique non-empty `id`, `role: "user"`,
   `content` as content blocks, and `source: { kind: "phronia" }`.
4. **Clear layering.**
   - `messages.ts` stays pure: rendering, digesting, message construction, and
     decision transformation; no host payload writes.
   - `subagent.ts` resolves child context and returns it; it does not touch
     host messages or call the pre-step decision.
   - `index.ts` is the only host adapter that calls `next()` and applies the
     decision injection.
5. **Delete the unsafe API.** Remove `applyPhroniaMessage` and its
   payload-writing types/exports so the mutation path cannot be reused.
6. **Preserve behavior.** Step 1/compaction prepend vs later append, one
   Phronia breadcrumb per decision, digest dedupe, skip keyword, session gate,
   dispatch plan reuse, child dedupe, and evidence writes remain unchanged.
7. **Regression coverage.** Tests must prove:
   - a deep-frozen payload passed to the pre-step handler is not mutated and
     does not throw;
   - a strict downstream listener reading `message.source.kind` for every
     message in the waterfall does not throw;
   - every message in the returned decision has `id`, `role`, and
     `source.kind`;
   - both main and subagent child paths satisfy the contract.
8. **Documentation.** Record the read-only payload / decision-only delivery
   invariant in ADR-0016 and prepare `spec-delta.md` for the dsh
   platform-integration contract (the spec itself is applied after integration,
   not committed on the code task branch).
9. **Constraints.** No new runtime dependencies; no `@deepseek-ai/*` runtime
   import or peer dependency; no changes to context content, digest algorithm,
   evidence schema, adapter generations, or host files; no package publish in
   this task.

## Acceptance Criteria

- [ ] No module under `packages/dsh-plugin/src` writes `payload.messages`,
      `payload.inbox`, or any other `agent/pre-step` payload field;
      `applyPhroniaMessage`, `DshInbox`, and the write-oriented
      `DshStepPayload` type are removed.
- [ ] Main pre-step returns a decision whose `messages` contains a Phronia
      message with non-empty `id`, `role: "user"`, `content` blocks, and
      `source.kind === "phronia"`; a deep-frozen input payload stays unchanged.
- [ ] Child first-step pre-step returns the same valid message shape; its
      deep-frozen payload stays unchanged; cached dispatch plan reuse and
      single-injection dedupe still hold.
- [ ] A strict downstream listener that reads `message.source.kind` for every
      message in the waterfall sees only valid `UserMessage` shapes and does
      not throw on either path (regression test).
- [ ] Existing behavior tests for digest dedupe, compaction re-injection,
      skip keyword, session gate, evidence, and dispatch admission pass.
- [ ] `pnpm --filter @phronia/dsh build`, `typecheck`, `lint`, and `test` pass.
- [ ] ADR-0016 documents the immutable payload / decision-only delivery rule;
      `spec-delta.md` captures the matching spec update.

## Notes

- Investigation evidence: `/private/tmp/phronia-dsh-kind-bug/REPORT.md`,
  summarized in `research/bug-report-findings.md`, including the captured
  stacks and before/after session events.
- Complex task: `design.md` and `implement.md` are required before
  `task.py start`.
- Out of scope: upstream host hardening (defensive `message.source?.kind` in
  built-in DSH plugins), changes to context policy/digest/schemas, and release
  publication.
