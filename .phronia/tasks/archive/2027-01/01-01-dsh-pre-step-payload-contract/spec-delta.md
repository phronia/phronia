# Spec delta

## Target files

- `.phronia/spec/cli/backend/platform-integration.md`
- `.phronia/spec/cli/backend/adapter-generations.md`

## Intended changes

1. In the dsh host plugin contract table, add an explicit `agent/pre-step`
   payload invariant: the payload is read-only; model-visible context is
   delivered only through the returned `enter` decision's `messages`; never
   write `payload.messages` or call `payload.inbox.push/replace`; every
   injected message is built by `phroniaMessage()` with `id`, `role: "user"`,
   content blocks, and `source: { kind: "phronia" }`.
2. In the `Injection` row, note that decision injection is the single channel
   and that digest dedupe/compaction re-injection still applies.
3. In the `Child context push` row, note that child context resolution returns
   the rendered context to the pre-step adapter and does not mutate the child's
   pre-step payload.
4. In `.phronia/spec/cli/backend/adapter-generations.md` under
   "Host-plugin activation", record the same rule for `agent/pre-step`: shared
   waterfall payloads are read-only input, and pre-step delivery uses the
   `enter` decision's `messages` array only.

## Rationale

The 2612.31.1 standard-preset crash was caused by `applyPhroniaMessage()`
writing an id-less/source-less user message into the shared pre-step payload
before `next()`. Downstream built-in listeners read `message.source.kind` and
threw, failing the turn before the model request. Payload mutation is also
ignored for delivery by the host. The invariant prevents reintroducing a
second, malformed delivery channel and fixes the `UserMessage` contract.

## Verification

- `pnpm --filter @phronia/dsh test`: 162 tests passed (including new
  deep-frozen payload + strict downstream-listener regression tests for main
  and child pre-step paths, and `phroniaMessage` / `injectPhroniaDecision`
  contract tests).
- `pnpm --filter @phronia/dsh build`, `typecheck`, and `lint`: passed.
- `grep` confirms no `applyPhroniaMessage`, `DshInbox`, `DshStepPayload`, or
  `payload.messages =` / `payload.inbox` writes remain under
  `packages/dsh-plugin/src`.
- `omv sync --check --json`: 6 targets ok, 0 drift.
