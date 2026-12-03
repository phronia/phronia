# Design: dsh terminal dispatch handle and settlement ledger

## 1. Status and scope

Follow-up to `12-02-dsh-parity` (released 2612.2.3). This design replaces the
native-display-name/live-event wait path with a Phronia-owned dispatch handle
and a replayable settlement ledger.

The core context/evidence layer is unchanged: `phronia context --event
subagent-spawn` remains the only admission/context authority. The plugin gains
the dispatch and settlement surfaces.

## 2. Components

```text
packages/dsh-plugin/src/
  dispatch.ts      # phronia_dispatch tool: policy -> host spawn -> handle
  ledger.ts        # global settlement recorder + lookup
  wait.ts          # phronia_wait: ledger first, live event second
  subagent.ts      # keep tools/pre-execute guard for native subagent calls
  tools.ts         # shared structural ToolDefinition/host-service types
  index.ts         # register dispatch/ledger/wait/commands/evidence
```

### Dependency rules

- `dispatch.ts` calls the project CLI (`phronia context`) for policy/context;
  it does not import `@phronia/core`.
- `ledger.ts` is pure state; it does not call the CLI.
- `wait.ts` reads the ledger and the host event bus; it does not duplicate
  policy.
- `index.ts` owns registration order: ledger listener first, then dispatch,
  wait, commands, and the native pre-execute guard.

## 3. Host API verification (implementation gate)

Before writing dispatch code, inspect the installed dsh 0.2.2-rc.5 source:

- `@deepseek-ai/dsh-subagent` — public activation/start API and the
  `SubagentStartRequest`/`SubagentActivation` types.
- `@deepseek-ai/dsh-tool-subagent` — how the native `subagent` tool builds the
  request and what its result exposes (name vs session id).
- `@deepseek-ai/dsh-agent` — `ctx.subagents` service methods, parent/catalog
  access, and `subagent/end` payload (`SubagentRunEndInfo`).
- `@deepseek-ai/dsh-session-projection` / `sessionQuery` — the parent
  `subagent/catalog` projection and whether it can map name -> child id.

Implementation order:

1. Prefer a public `ctx.subagents` activation/start method that returns a
   `SubagentActivation` with `childId`, `name`, and `result`.
2. If no public start method exists, call the native `subagent` tool through
   `ctx.tools.execute` and resolve the child id from the parent
   `subagent/catalog` projection; never parse free-form display text.
3. If neither can prove a child id, stop and report the blocker. Do not ship a
   handle that is only a guessed name.

The selected path is recorded in code comments and the ADR; a version shard may
select a different path for dsh 0.1.x.

## 4. `phronia_dispatch` contract

Tool name: `phronia_dispatch`.

Input schema:

```json
{
  "role": "implement | check | research",
  "task_ref": ".phronia/tasks/... (optional; first-line Active task wins)",
  "prompt": "the actual task instruction",
  "name": "optional child name; default phronia-agent-<role>",
  "background": "optional; only when the host exposes it"
}
```

Behavior:

1. Normalize the role.
2. Build the child prompt with `Active task: <path>` as the first line and the
   exact role skill name. The child must load exactly one role skill.
3. Call `phronia context --event subagent-spawn` with the parent session id,
   task ref, role, prompt, and `allowSingleSessionFallback:false`.
4. If the plan contains a deny, return a model-visible `denied` result with the
   code/reason/next steps; start no child. Do not throw an opaque error that
   hides the policy reason.
5. If allowed, start the child through the verified host path. Attach the
   allowed context at dispatch (or rely on the child first-step decision; do
   not duplicate).
6. Record `{childId, name, parentSessionId}` in the ledger immediately.
7. Return `{childId, name, state:"started"}`. The model uses `childId` for
   `phronia_wait`.

Output schema (for `output.render`):

```json
{
  "childId": "session id",
  "name": "phronia-agent-<role>",
  "state": "started | denied",
  "code": "optional deny code",
  "reason": "optional reason"
}
```

Tool definition uses the official shape: `name`, `description`, `parameters`,
`output: { schema, render }`, `execute(args, exec)`, optional `timeoutMs`.

## 5. Settlement ledger

```ts
interface Settlement {
  childId: string;
  parentSessionId: string | null;
  name: string | null;
  state: "completed" | "failed" | "aborted" | "refused" | "max-tokens" | "unknown";
  reason?: string;
  reportPath?: string;
  at: string;
}

class SettlementLedger {
  recordDispatch({childId, name, parentSessionId}): void;
  recordEnd(info: SubagentRunEndInfo): Settlement;
  getById(childId, parentSessionId?): Settlement | null;
  getByName(name, parentSessionId?): Settlement | null;
  prune(maxEntries = 512): void;
}
```

Rules:

- Registered once at plugin `apply` before any dispatch.
- `subagent/end` is the source of truth for terminal state; `existingSettlement`
  is no longer the only path.
- `getByName` is parent-scoped; a name from another parent never matches.
- `recordDispatch` makes the name -> id mapping available before settlement.
- If the host event payload lacks a name, the dispatch record supplies it.
- No prompt/task text; bounded memory; clear on unload.

## 6. `phronia_wait` rewrite

Resolution order:

1. `subagent_id` (child session id) -> `ledger.getById`.
2. `name` + parent session -> `ledger.getByName` / dispatch record.
3. If a settlement is recorded, return it immediately.
4. Otherwise subscribe to live `subagent/end` for the direct child, with the
   parent filter.
5. If no id/name can be resolved and no settlement exists, return
   `state:"unknown"` with a clear reason (fail closed).
6. The host `timeoutMs` remains a last-resort guard; it must not be the normal
   path.

No polling, sleep, `job_output`, repeated `list_agents`, or shell reads of
session files.

## 7. Workflow and evidence

- dsh sub-agent block: call `phronia_dispatch` with the role/task/prompt; use
  the returned `childId` in `phronia_wait` after independent work.
- Native `subagent`: keep the existing `tools/pre-execute` admission guard and
  child first-step context; the workflow uses it only when
  `phronia_dispatch` is unavailable.
- Capability line: `phronia_dispatch=yes|no; phronia_wait=yes|no;
  subagent_background=supported|foreground-only|unknown`.
- Evidence events include the dispatch tool registration and the settlement
  listener; capabilities add `dispatch: true`.
- Doctor reports the dispatch/wait fallback and the native fallback.

## 8. E2E

Harness (extend `packages/dsh-plugin/e2e`):

- Temporary `HOME` + `DSH_HOME` profile; `DSH_E2E_PLUGIN_SPEC` (published or
  local) and `DSH_E2E_PATCH` (PhantomQoder `deepseek-flash`).
- Scenario A: main context injection.
- Scenario B: planning-task dispatch through `phronia_dispatch` -> denied
  before spawn.
- Scenario C: dispatch `demo-task`; assert handle `{childId, name}`; child
  context + role skill; wait after the child settles -> `completed` from ledger.
- Scenario D: unknown child -> fail closed, no timeout hang.
- Assert on model/child output or decompressed session data; do not grep a
  compressed transcript as a pass.
- No polling/sleep; no network except the host model endpoint.

## 9. Version and failure behavior

| Condition | Behavior |
| --- | --- |
| Public dispatch API available | use it; return the real child id |
| Only native tool available | call it; resolve id from parent catalog |
| Host cannot prove a child id | no `phronia_dispatch` handle; native fallback + evidence false |
| Child settles before wait | ledger replay returns the terminal state |
| No settlement and no live child | fail closed `unknown`, bounded timeout |
| Cross-parent name | reject |
| Plugin unload | dispose listeners; ledger cleared |
| Unknown dsh version | native fallback, evidence degraded |

## 10. Tests

- Unit/fake host: dispatch allow/deny, handle return, ledger replay,
  name/id lookup, cross-parent, non-success states, unload, no polling.
- Contract: context plan for dispatch/admission unchanged; golden tool output.
- Real host: Scenarios A-D above; one dsh 0.2.2-rc.5 run.
- Regression: native `subagent` fallback still passes the admission guard and
  child context; other platforms unchanged.

## 11. Release

After coordinator acceptance:

- OMV `change_type=feature` (new dispatch tool); build, `pnpm verify`, release
  commit/tag, GitHub Release, publish core/cli/dsh.
- Update ADR-0016, DSH.md, platform-integration, adapter-generations, platform
  map, docs-site migration guide.
- The implement sub-agent does not commit, push, publish, or archive.

## 12. Anti-debt invariants

1. One context authority: `phronia context`; dispatch does not duplicate rules.
2. One settlement authority: the ledger; wait does not guess from text.
3. A handle is only returned when the host proves a child id.
4. Native fallback is explicit, guarded, and evidence-visible.
5. No polling/sleep/job_output/list_agents loops.
6. No new runtime dependencies.
7. Every new path has a unit test and a real-host assertion.
8. Docs/ADR/evidence change with the code.
