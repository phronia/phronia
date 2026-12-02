# ZCode parity audit (dsh target)

Date: 2026-12-02
Scope: inventory of what "ZCode-level support" means in Phronia, so the dsh
design can be judged against a concrete reference instead of an impression.

## Files that define the ZCode integration

| Concern | Path | What it does |
| --- | --- | --- |
| Configurator | `packages/cli/src/configurators/zcode.ts` | Writes skills, commands, agents, shared hooks, project plugin |
| Plugin manifest + hooks | `packages/cli/src/templates/zcode/plugin.ts` | `.zcode/plugins/phronia/` with `plugin.json`, `hooks/hooks.json`, `hooks/bridge.mjs` |
| Plugin repair | `packages/cli/src/configurators/zcode-plugin.ts` | `ensureZcodePlugin` installs/repairs the workspace plugin |
| Agent prompts | `packages/cli/src/templates/zcode/agents/*.md` | `phronia-implement`, `phronia-check`, `phronia-research` |
| Hook bridge | `packages/cli/src/commands/hook.ts` | `phronia hook --platform zcode --event ...` resolves the nearest `.phronia` root and delegates to the Python shim |
| Shared shims | `packages/cli/src/templates/shared-hooks/` | Session-start, workflow-state, sub-agent context, shell session context |
| Capability declaration | `packages/core/src/platform/capabilities.ts` | plugin mechanisms, `loopControl: hooks`, `hookPolicy: block` |

## ZCode event surface

`plugin.ts` registers four process hooks:

- `SessionStart` (`startup|clear|compact`) -> `session-start`
- `UserPromptSubmit` -> `user-prompt`
- `PreToolUse` matcher `Agent|Task` -> `subagent-spawn`
- `PreToolUse` matcher `Bash` -> `pre-shell`

Each hook runs `node ${ZCODE_PLUGIN_ROOT}/hooks/bridge.mjs --event <event>`.
The bridge runs `phronia hook --platform zcode --event <event>`, which
resolves the project root from `ZCODE_PROJECT_DIR`/cwd and executes
`.zcode/hooks/phronia-hook.py`. The Python shim calls the same
harness-neutral context core and renders the ZCode envelope.

## Capability matrix entry

From `packages/core/src/platform/capabilities.ts`, ZCode is:

- `sessionStart`: hook SessionStart
- `subagentContext`: hook PreToolUse Agent|Task (prompt mutation)
- `workflowState`: hook UserPromptSubmit
- `shellIdentity`: hook ticket
- `agentDefinitions`: native `.zcode/agents`
- `loopControl`: hooks
- `subagentExecution`: unknown (W0)
- `hookPolicy`: `block` (verified deny)

## What "align with ZCode" therefore means

1. Automatic SessionStart context (no manual skill load).
2. Per-turn workflow-state breadcrumb.
3. Push sub-agent task context before the child runs.
4. Dispatch admission: a policy denial can stop the spawn.
5. Shell identity: every managed shell resolves the current session.
6. Native role definitions for implement/check/research.
7. Utility commands surfaced by the host.
8. Coordinator remains gated, not automatically granted.

## Gaps on dsh today (main branch)

- No SessionStart hook; only pull-based skills.
- No native sub-agent dispatch; implement/check/research are inline.
- No workflow-state injection.
- No shell identity bridge; only passive `DSH_SESSION_ID`.
- No role skills; `.dsh/agents` is explicitly absent.
- No dispatch admission.
- No host commands; entry points are skills only.

`phronia doctor --platform dsh` confirms: `context.sessionStart`,
`context.subagent`, `context.workflowState`, and `task.dispatchAdmission` are
unavailable; `rules.gate` is the only advanced capability available.

## Parity conclusion

Project assets alone cannot reach ZCode parity because dsh exposes no
project-level hook surface. Parity requires a host bridge (a profile-scoped
dsh plugin). The bridge can use dsh's plugin API to match every ZCode row
except coordinator/per-task worktrees, which are a separate capability axis.
