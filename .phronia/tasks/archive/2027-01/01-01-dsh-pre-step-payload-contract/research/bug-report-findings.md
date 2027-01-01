# Bug investigation: `@phronia/dsh` pre-step payload corruption

Source report: `/private/tmp/phronia-dsh-kind-bug/REPORT.md`
Affected package: `@phronia/dsh@2612.31.1`
Reported host: DSH Desktop/Web `0.4.0-rc.2` (`@deepseek-ai/dsh-web-app@0.4.0-rc.2`), standard agent preset
Observed error: `Cannot read properties of undefined (reading 'kind')`
(`turn/end` reason `{kind:"error", error:{code:"UNKNOWN"}}`)

## Confirmed mechanism

`agent/pre-step` is a Cordis waterfall `(payload, next)`. The plugin performs
two injection actions:

1. **Payload mutation** — `applyPhroniaMessage(payload, rendered, {first})`
   builds `{ role: "user", content: rendered }` (no `id`, no `source`) and either
   calls `payload.inbox.prepend/replace` or assigns a new array to
   `payload.messages`. It runs before `await next?.()`.
2. **Decision injection** — after `next()`, `injectPhroniaDecision(decision, ...)`
   returns a new `enter` decision whose `messages` contains
   `phroniaMessage(rendered)`:
   `{ id: randomUUID(), role: "user", content: [{type:"text", text}],
   source: { kind: "phronia" } }`.

The host ignores the payload mutation for model-visible delivery; the decision
`messages` is the documented delivery channel (also stated in ADR-0016 and the
platform integration spec).

Call sites of the mutation:

- `packages/dsh-plugin/src/index.ts` — `createPreStepHandler` main-session path.
- `packages/dsh-plugin/src/subagent.ts` — `injectChildFallback` child first-step
  path. Its caller in `index.ts` already receives the rendered context through
  `onRendered` and injects it via `injectPhroniaDecision(..., {first:true})`.

## Why it crashes standard-preset turns

Hook order is registration order. In the desktop/web standard preset,
`dsh-tool-skill` and `dsh-agent-instructions` mounts after the profile-level
Phronia plugin, so they run downstream of Phronia's `next()`. They iterate
`payload.messages` and read `message.source.kind`:

- `dsh-tool-skill` — `invokedSkillNames()` (compiled `lib/index.js:1058`)
- `dsh-agent-instructions` — `visibleBaselineSource()` (compiled
  `lib/index.js:1612`)

The injected bare object has `source === undefined`, so the read throws
`TypeError: Cannot read properties of undefined (reading 'kind')`. The
exception propagates out of the pre-step waterfall into the agent loop, which
records `turn/end {kind:"error", code:"UNKNOWN"}` before any model request.

In the headless profile the preset listeners are mounted before Phronia; they
capture the original `payload.messages` array reference before calling `next()`.
Because Phronia replaces `payload.messages` with a new array, earlier listeners
do not observe the corrupt entry. The bug is therefore masked in headless
testing and intermittent in real sessions (injection is skipped when the digest
is unchanged).

## Verification evidence from the report

Applying a temporary patch that removes the two `applyPhroniaMessage` calls and
the function makes turn 1 complete (`turn/end {"kind":"completed"}`), with:
- one `user/message` having `source.kind = "phronia"` and an `id`;
- a normal Core Attention `compact-checkpoint` message still present;
- no `reading 'kind'` error.

Stack excerpts and before/after session events are in the source report and
`stack.log` / `session-events-before-after.txt` under
`/private/tmp/phronia-dsh-kind-bug/`.

## Design conclusion

The mutation path is both unsafe and redundant. The durable fix is to make the
`agent/pre-step` payload strictly read-only in the plugin and route all
model-visible context through the decision `messages` built only by
`phroniaMessage()`. The child-context path should return the rendered context
to the host adapter instead of writing it into the payload or smuggling it via
an `onRendered` callback.
