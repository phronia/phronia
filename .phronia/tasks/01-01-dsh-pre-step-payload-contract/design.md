# dsh pre-step payload contract design

## Problem statement

`packages/dsh-plugin` currently uses two injection mechanisms in the
`agent/pre-step` waterfall:

1. **Payload mutation** via `applyPhroniaMessage(payload, rendered, { first })`
   in `messages.ts`, called from `index.ts` (main path) and `subagent.ts`
   (child path). It constructs `{ role: "user", content: rendered }` and either
   invokes `payload.inbox.prepend/replace` or replaces `payload.messages` with
   a new array.
2. **Decision injection** via `injectPhroniaDecision(decision, rendered, ...)`,
   which builds a complete identified `UserMessage` through `phroniaMessage()`
   and returns a new `enter` decision.

The host ignores payload mutation for model-visible delivery; the decision
`messages` is the documented delivery channel. Worse, the shared waterfall
payload is visible to downstream listeners. Built-in listeners in the DSH
standard preset read `message.source.kind` for every message; the bare object
from `applyPhroniaMessage` has no `source`, so it throws
`TypeError: Cannot read properties of undefined (reading 'kind')` and fails the
whole turn. Headless profiles mask the bug because their listeners are mounted
before Phronia and captured the original `payload.messages` array reference,
which Phronia replaces rather than mutates.

The fix is not only "delete one call": the mutation API encodes a wrong contract
and makes the child path use an `onRendered` callback to smuggle the rendered
context back to the caller. The target design makes the contract and layering
explicit.

## Target architecture

| Module | Responsibility | Must not do |
|---|---|---|
| `messages.ts` | Pure rendering, digesting, marker checks, `phroniaMessage()` construction, `injectPhroniaDecision()` transformation | Mutate host payloads or decisions; own host event shapes for writes |
| `subagent.ts` | Evaluate/reuse child `subagent-spawn` plan, dedupe, diagnose, and **return** the child context to inject | Construct host decisions or write messages into payloads |
| `index.ts` (`createPreStepHandler`) | Host adapter: read payload, observe session gate/cwd, run bridge, call `next()`, apply `injectPhroniaDecision` for both main and child branches | Any other message insertion channel |
| `injection.ts` / `payload.ts` | Dispatch plan cache; defensive payload readers (read-only) | Payload writes |

### Contract invariants

1. **The `agent/pre-step` payload is read-only.** No assignment, deletion, or
   host mutator call on the payload or its nested fields. The payload is input
   for session/prompt/step/cwd derivation only.
2. **Delivery is the `PreStepDecision`.** A model-visible message exists only
   in the `enter` decision's `messages` array returned from the waterfall
   listener.
3. **One constructor.** Every Phronia-injected message is created by
   `phroniaMessage(rendered)` and carries
   `{ id: randomUUID(), role: "user", content: [{ type: "text", text }],
   source: { kind: "phronia" } }`. No other code creates user messages.
4. **One adapter boundary.** Only `index.ts`'s pre-step handler invokes
   `injectPhroniaDecision` and `next()`. Lower layers return data, not host
   mutations.
5. **Pure transformation.** `injectPhroniaDecision` returns a new decision
   object and a new messages array; the input decision/messages array is not
   modified. This keeps payload and downstream decisions shareable and safe.

## Concrete changes

### `packages/dsh-plugin/src/messages.ts`

- Remove `applyPhroniaMessage`.
- Remove write-oriented payload types `DshInbox` and `DshStepPayload` (they are
  only used by the removed function and its casts). Keep/read host payloads via
  `asRecord`/typed readers in `payload.ts`.
- Replace the loose `DshMessage` with `DshUserMessage`:
  ```ts
  export interface DshUserMessage {
    id: string;
    role: "user";
    content: readonly unknown[];
    source: { kind: string; [key: string]: unknown };
    [key: string]: unknown;
  }
  ```
  `phroniaMessage(rendered: string): DshUserMessage` returns the exact shape
  above with content `[{ type: "text", text: rendered }]`.
- Keep `stripPhroniaMessages`, `isPhroniaMessage`, `hasPhroniaMarker`,
  `hasMarker`, `injectPhroniaDecision`; update `injectPhroniaDecision` to work
  with the typed message and document that it is a pure transform of the
  decision.
- Update module header to state the read-only payload / decision-only delivery
  rule.

### `packages/dsh-plugin/src/subagent.ts`

- Remove `applyPhroniaMessage`, `DshStepPayload` imports, and the payload write
  call in the child fallback path.
- Replace `injectChildFallback(...)` with `resolveChildContext(...)` returning
  `RenderedContext | null`:
  - returns `null` for every existing "do not inject" case (not subagent,
    step > 1, missing role/session, no project root, bridge failure, deny,
    already marked/injected, empty rendering);
  - returns the rendered context when the caller should inject it;
  - marks the injected key and runs the same diagnostics as before.
- Remove `onRendered` from `ChildFallbackDeps`; the caller receives the return
  value directly.
- Update the module header to describe that child context resolution returns
  data and the pre-step handler owns delivery.

### `packages/dsh-plugin/src/index.ts`

- Remove `applyPhroniaMessage`, `DshInbox`, `DshStepPayload` imports and the
  `DshInbox` re-export.
- Main branch: remove the `applyPhroniaMessage(payload, ...)` call. Keep
  `injectPhroniaDecision(decision, rendered.rendered, { first })` as the only
  insertion.
- Child branch: replace the `childRender` holder + `onRendered` callback with
  `const rendered = await resolveChildContext(...)`, then after `next()` return
  `rendered ? injectPhroniaDecision(decision, rendered.rendered, { first: true })
  : decision`.
- Keep digest dedupe, compaction detection, skip keyword, session gate,
  evidence writing, and state updates as-is.

## Why this shape

- **Removing the mutation API** (not just its call sites) prevents a future
  contributor from reusing a payload-writing helper and removes misleading
  types. This is a small internal surface: `packages/dsh-plugin` has no exports
  for `subagent.ts`/`messages.ts` beyond the package root `index.js`, and
  `DshInbox` was only re-exported for typing.
- **Returning rendered context from the child path** removes the `onRendered`
  callback side channel and leaves a single place in `index.ts` that knows how
  to turn rendered context into a host decision. `subagent.ts` becomes a
  policy/plan resolver; `messages.ts` becomes the message/decision pure core;
  `index.ts` remains the Cordis adapter.
- **No production runtime guard is added** for arbitrary downstream listeners.
  The plugin must emit conforming `UserMessage`s; validating all host messages
  would not fix the contract violation and would add per-turn overhead.
- **Keep `phroniaMessage` as the sole constructor** so message-shape tests can
  assert one invariant instead of chasing multiple ad-hoc object literals.

### Rejected alternatives

- *Keep `applyPhroniaMessage` but construct a valid `UserMessage`.* Still
  writes into the shared payload, still has a second delivery channel the host
  ignores, and still risks ordering conflicts with downstream listeners.
- *Keep the `onRendered` callback and only delete the mutation call.* Leaves an
  awkward side-channel and a hidden coupling; returning the rendered context is
  simpler and makes tests assert real data flow.
- *Rely on upstream DSH hardening (`message.source?.kind`).* A separate
  optional upstream report at most; Phronia must stop producing malformed
  messages regardless.

## Compatibility and rollout

- The change is source-only in `packages/dsh-plugin`. Decision-based delivery
  is already the documented channel on every declared DSH generation
  (`dsh@v1`/`v2`/`v3`), so no adapter shard, schema version, or `engines.dsh`
  change is needed.
- Behavior for digest dedupe, compaction re-inject, child plan reuse, dispatch
  admission, wait, commands, and evidence is intentionally unchanged.
- Rollback: revert the change set. There is no migration or persisted-data
  format change. Consumers on `@phronia/dsh@2612.31.1` need the next published
  package version; publishing is outside this task.

## Testing strategy

- Add small test helpers:
  - `deepFreeze(value)` — recursively freezes objects/arrays before passing a
    payload to the handler; any attempted write throws in strict mode and
    detects the old bug directly.
  - `strictDownstreamListener`/`assertUserMessages` — iterates messages and
    reads `message.source.kind` (and requires `id` and `role`), mirroring the
    built-in `dsh-tool-skill` / `dsh-agent-instructions` behavior, then
    returns an `enter` decision whose messages are `payload.messages`.
- Update existing tests that currently assert `payload.messages` grew after
  calling the handler or `injectChildFallback`; instead assert the returned
  decision messages and that the payload is unchanged.
- Add regression tests for main and child paths with frozen payloads and a
  strict downstream listener; assert each injected message is from
  `phroniaMessage()` with non-empty `id`, `role: "user"`, `content` blocks, and
  `source.kind === "phronia"`.
- `messages.test.ts` covers `phroniaMessage` and `injectPhroniaDecision`
  directly (prepend/append/strip, non-`enter` decision pass-through, original
  objects untouched).
- Existing regression tests for dedupe/compaction/skip/session gate/evidence/
  dispatch admission remain and must pass.

## Documentation and spec delta

- `docs/adr/0016-dsh-host-plugin.md`: add a subsection recording the
  `agent/pre-step` payload is read-only, delivery is only
  `PreStepDecision.messages`, every injected message is identified with
  `source.kind`, and why standard-preset ordering exposed the previous
  mutation.
- Task `spec-delta.md` targets:
  - `.phronia/spec/cli/backend/platform-integration.md` — state the immutable
    payload / decision-only contract in the dsh host plugin section.
  - `.phronia/spec/cli/backend/adapter-generations.md` — record the same
    invariant under host-plugin activation if it references pre-step behavior.

## Not in this task

- No upstream DSH patch or host package edits.
- No changes to context content, digest algorithm, evidence schema, adapter
  generations, or plugin version.
- No package publication or git commit decision beyond the normal task flow.
