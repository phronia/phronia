# Design: dsh host plugin subagent wait commands (Phase 2)

Inherits the parent design `../12-02-dsh-parity/design.md` (sections 5.2-5.5,
5.8, 6.2, 6.4, 7-8, 15-17). This document records the Phase 2 deltas.

## 1. Scope and dependency

Depends on Phase 1 commit `e4b7a047`.

Phase 2 adds the parity surfaces that require host tool/command services:

- `tools/pre-execute` for the dsh subagent tool: attach task context and
  enforce dispatch admission.
- Child-side `agent/pre-step` injection for subagent sessions.
- `phronia_wait`, an event-driven settlement tool over `subagent/end`.
- `/phronia-status`, `/phronia-finish`, `/phronia-doctor`.
- Evidence-driven background/foreground dispatch rendering.

Coordinator mode remains out of scope: dsh subagents inherit the workspace,
not a per-task worktree.

## 2. Service availability and plugin lifecycle

The plugin must remain loadable when a profile lacks an optional service.

- Declare the standard services in `inject` (`commands`, `shellEnv`,
  `subagents`, `tools`, `sessionProjections`). Cordis throws if a service is
  read without injection; a profile that lacks one leaves the plugin pending.
- In `apply`, probe `ctx.tools`, `ctx.commands`, and a subagent settlement
  source. Register each surface only when the host exposes it.
- If a surface is absent, emit one diagnostic and record the corresponding
  evidence capability as false. Do not fail plugin load and do not silently
  claim the feature.
- The fake-host tests must cover: all services present, each service absent,
  and unload/dispose.

If the host cannot expose a service without a declared `inject`, document the
trade-off and prefer a separate optional companion plugin over making the
Phase 1 injection unavailable. Do not regress Phase 1.

## 3. `tools/pre-execute` admission

Target: the dsh subagent tool (`capabilitiesFor("dsh", adapterId).toolNames
.subagent`).

Official pre-tool decisions are exactly `allow | deny | cancel | ask`.
`accept` and `additionalContexts` are post-tool fields and MUST NOT be used
here. Pre-execute cannot attach context or rewrite arguments.

Flow:

1. Read the tool name and arguments from the waterfall payload.
2. Parse the role from the prompt/args. Accept `phronia-agent-<role>` and
   normalize legacy `trellis-agent-<role>`.
3. Parse `Active task: <path>` from the first prompt line when present.
4. Call `phronia context --event subagent-spawn --platform dsh --json` with:
   - `hints.sessionId` = parent session id;
   - `hints.parentSessionId` = same parent;
   - `hints.toolName` = the dsh tool name;
   - `hints.agentType` = normalized role;
   - `hints.prompt` = the dispatch prompt;
   - `hints.taskRef` = parsed task path;
   - `hints.allowSingleSessionFallback: false`.
5. Map the response:
   - `deny` mutation -> `{ kind: "deny", reason }` or `{ kind: "ask", reason }`
     when the host/profile requires approval. The reason is model-visible and
     includes the next steps.
   - otherwise -> `{ kind: "allow" }` and cache the evaluated plan by
     role + task for the child's first step.
6. Never rewrite the prompt and never attach context here. A
   `set-prompt`/`prepend-prompt` mutation is recorded as a diagnostic; the
   blocks are delivered at the child's first step.

Admission proof:

- A fake-host test must prove a denied dispatch does not start a child.
- `hookPolicy` in evidence becomes `block` only after that proof; if the host
  only supports `ask`, record `ask`; if neither is available, keep `inject`.
- No evidence upgrade without the event in `events`.

## 4. Child-side primary injection

`agent/pre-step` on a session whose header origin is `subagent`:

- Use the plan cached by the dispatch admission step when role + task match.
- Otherwise call `phronia context --event subagent-spawn` with the child
  session id and the role parsed from the child's skill/prompt.
- Inject the blocks as a `<system-reminder>` message at the child's first
  step.
- Dedupe by digest and by the shared message marker; if the dispatch step
  cached the plan but did not deliver a message, the child step is the
  delivery point.
- This is the primary push path. The role skill pull prelude remains the
  fallback when the plugin is absent.
- Do not inject Phase 2 context into the main session; Phase 1 handles it.

## 5. `phronia_wait`

Register `phronia_wait` when `ctx.tools.register` and `ctx.on` exist.
`ctx.subagents` is optional: it is used only to resolve a child name to a
session id. Without it, accept session ids and reject names with a clear
reason. Do not disable the wait tool just because the catalog service is
absent.

The tool definition must match the official `ToolDefinition`:

```ts
{
  name: "phronia_wait",
  description: "...",
  parameters: { subagent_id: { type: "string", required: true } },
  output: { schema: { type: "object", ... } },
  execute(args, exec) { ... },
  isConcurrencySafe: () => true
}
```

`execute` is the field; `handler` and `inputSchema` are not part of the
official tool definition.

Input: `subagent_id` — a direct child name or session id returned by the
subagent tool.

Semantics:

- Subscribe to the direct child's settlement before/while waiting; do not
  poll, sleep, `job_output`, or list agents repeatedly.
- Resolve names to session ids through the host catalog when the host returns
  a name.
- Return `{ subagentId, state, reason?, reportPath? }`:
  - `completed` only for a successful settlement;
  - `failed` / `aborted` / `refused` / `max-tokens` / `unknown` are
    non-success and include the reason.
- Cancellation follows the tool signal; dispose listeners on unload/cancel.
- A settlement from a different parent session is ignored.
- A stale catalog entry must not be matched by name alone; compare epoch or
  session id when available.

Evidence: `wait: true` only when the settlement event and tool registration
both succeed.

## 6. Background/foreground rendering

Evidence adds:

```json
"subagentBackground": "supported" | "foreground-only" | "unknown"
```

Version rules (encode in `compat.ts`, verify against the host docs):

- 0.1.x and 0.2.0.x: `run_in_background` exists -> `supported`.
- 0.2.1-alpha.2+ removed `run_in_background`; use a verified native
  notification/yield path if known, otherwise `foreground-only`.
- Unknown version -> `unknown`; the workflow uses foreground.

The plugin adds one capability line to its injected session context:

```text
Phronia dsh host: phronia_wait=yes|no; subagent_background=supported|foreground-only|unknown
```

The workflow's dsh sub-agent block instructs:

- both available -> background dispatch + `phronia_wait` once per dependent
  child;
- otherwise -> foreground dispatch;
- never poll, sleep, or leave a background child without a wait path.

Core stays neutral: the capability line is produced by the plugin, not by a
dsh branch in `@phronia/core/context`.

## 7. Commands

Register only when `ctx.commands` is available. All commands set
`recordInput: false` and reject unexpected input/attachments.

| Command | Behavior |
| --- | --- |
| `/phronia-status` | Active task + git status; read-only; no model message |
| `/phronia-finish` | Read-only completion checklist; does not clear the active task |
| `/phronia-doctor` | `--check` read-only; `--fix` repairs project `@phronia/dsh` template drift only |

Commands call the project CLI with the resolved session id; no workflow logic
is duplicated. `/phronia-doctor` must not write the user profile.

## 8. Evidence updates

Add to the handshake:

- `events`: `tools/pre-execute`, `subagent/end`, `commands` when registered.
- `capabilities`:
  - `subagentContext: true` when pre-execute context attachment works;
  - `dispatchAdmission: "block" | "ask" | "inject"`;
  - `wait: true` when `phronia_wait` is registered;
  - `commands: true` when commands are registered;
  - `subagentBackground` from the version matrix.
- Never write `block` without the admission proof test.

Doctor reports the new evidence and feature availability. No static matrix
mutation.

## 9. Failure and degradation

| Failure | Behavior |
| --- | --- |
| `ctx.tools` absent | no dispatch hook; evidence `subagentContext:false`; pull role skill remains |
| pre-execute bridge fails | `next()` (do not block); diagnostic once |
| deny path unverified | `ask`/`inject`; never claim block |
| `subagent/end` absent | no wait tool; workflow foreground |
| wait signal aborted | tool returns aborted; listeners disposed |
| commands service absent | no commands; evidence false |
| command CLI fails | error result with a safe message; no model message |

No failure path returns success.

## 10. Tests

- Fake host with `tools`, `commands`, `subagents`, `subagent/end`.
- Pre-execute: allow, deny, ask, cancel; no context attachment; prompt-mutation
  diagnostic.
- Admission proof: denied dispatch does not create a child.
- Child pre-step: primary injection from the cached plan, dedupe, no
  main-session injection.
- Wait: completed, failed, aborted, refused, max-tokens, unknown, stale name,
  wrong parent, cancellation, unload.
- Commands: registration, no model message, read-only finish, doctor fix
  scope.
- Evidence: capabilities/events, no block without proof, version matrix.
- Workflow: capability line and background/foreground text.
- E2E (gated): one host with `run_in_background`, one without.

## 11. Exit criteria

- ZCode parity rows green except coordinator.
- Denied dispatch is blocked/asks with a reason; proof test exists.
- Context is attached to the child's dispatch and deduped.
- `phronia_wait` settles on the native event and fails closed.
- Background/foreground follows evidence; no polling.
- Commands are read-only where stated and do not pollute model history.
- No regression for Phase 1 or other platforms.
