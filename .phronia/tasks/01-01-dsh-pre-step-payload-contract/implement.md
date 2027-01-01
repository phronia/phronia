# dsh pre-step payload contract implementation plan

## Ordered checklist

- [x] In `packages/dsh-plugin/src/messages.ts`, remove
      `applyPhroniaMessage`, `DshInbox`, and `DshStepPayload`; replace
      `DshMessage` with the required `DshUserMessage` shape; type
      `phroniaMessage` as returning it; keep `injectPhroniaDecision` a pure
      transform; update the module contract comment.
- [x] In `packages/dsh-plugin/src/subagent.ts`, remove the
      `applyPhroniaMessage`/`DshStepPayload` usage; rename
      `injectChildFallback` to `resolveChildContext` returning
      `RenderedContext | null`; remove the `onRendered` dependency and update
      call sites/module comments.
- [x] In `packages/dsh-plugin/src/index.ts`, remove the payload mutation import,
      call, and `DshInbox` re-export; update the child branch to use the
      returned rendered context and keep `injectPhroniaDecision` as the only
      insertion site.
- [x] Update `packages/dsh-plugin/test/messages.test.ts`: delete
      `applyPhroniaMessage` tests; add `phroniaMessage` shape tests and
      `injectPhroniaDecision` tests (prepend/append/strip, non-enter
      pass-through, input untouched).
- [x] Update `packages/dsh-plugin/test/index.test.ts`: replace payload-mutation
      assertions with decision-message assertions; add deep-frozen payload +
      strict downstream `message.source.kind` listener regression tests for
      both main and child pre-step paths.
- [x] Update `packages/dsh-plugin/test/subagent.test.ts`: adapt tests to
      `resolveChildContext` returning rendered context and assert payloads are
      unchanged, including a frozen payload case; keep plan reuse, dedupe,
      deny, and dispatch admission tests passing.
- [x] Add the ADR-0016 subsection documenting the read-only pre-step payload
      invariant and create the task `spec-delta.md` for the platform-integration
      and adapter-generations contract notes (do not edit `.phronia/spec/**` on
      this branch).
- [x] Run the verification commands, review the diff for any remaining payload
      writes, and record results.

## Verification commands

```sh
pnpm install --frozen-lockfile
pnpm --filter @phronia/dsh build
pnpm --filter @phronia/dsh typecheck
pnpm --filter @phronia/dsh lint
pnpm --filter @phronia/dsh test
grep -rn "applyPhroniaMessage\|payload\.messages\s*=\|payload\.inbox" packages/dsh-plugin/src packages/dsh-plugin/test
omv sync --check --json
```

If dependencies are already installed, `pnpm install --frozen-lockfile` is a
no-op. The key requirement is that build, typecheck, lint, and the full
`@phronia/dsh` test suite pass after the change.

## Review gates

1. No code under `packages/dsh-plugin/src` writes to the pre-step payload
   (`payload.messages = ...`, `payload.inbox.*`, in-place message pushes on a
   payload array, etc.); the removed API no longer exists.
2. Every message placed in a pre-step decision is produced by
   `phroniaMessage()` with non-empty `id`, `role: "user"`, content blocks, and
   `source.kind === "phronia"`; no ad-hoc user-message literals remain in
   `src/`.
3. The frozen-payload regression test would fail against the pre-fix code
   (attempted payload write throws) and passes after the fix.
4. Main and child paths both return valid decisions through
   `injectPhroniaDecision`, and the downstream strict-listener test does not
   throw.
5. Behavior parity: digest dedupe, compaction re-injection, skip keyword,
   session gate, child plan reuse, dispatch admission, and evidence tests all
   pass.
6. Docs/spec-delta prepared; no `.phronia/spec/**` edits on the branch; no new
   runtime dependencies or `@deepseek-ai/*` imports.

## Completion evidence

- `pnpm --filter @phronia/dsh test`: 15 files, 162 tests passed. New regression
  coverage includes `index.test.ts > keeps the pre-step payload read-only and
  returns identified user messages`, `index.test.ts > keeps a child pre-step
  payload read-only and returns a valid child message`, the frozen payload
  check in `subagent.test.ts > resolves the child plan at the first step on the
  primary path`, and contract tests in `messages.test.ts` for `phroniaMessage`
  and `injectPhroniaDecision`.
- `pnpm --filter @phronia/dsh build`, `typecheck`, and `lint`: passed.
- `pnpm typecheck` (core build + cli/dsh/testing typecheck): passed.
- `pnpm verify` (full repository: layout, typecheck, shims, lint, build, tests): passed under a clean environment (`TZ=UTC`, host `*_PROJECT_DIR` vars unset; the pre-existing Jan-2 date-sensitive `task.py rename` fixture collides only in the local CST calendar).
- `grep` for `applyPhroniaMessage`, `DshInbox`, `DshStepPayload`,
  `payload.messages =`, `payload.inbox` under `packages/dsh-plugin/src`:
  no matches.
- `omv sync --check --json`: `ok: true`, 6 targets `ok`, 0 drift.
