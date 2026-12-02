# Design: dsh native subagent baseline (Phase 0)

Inherits the parent design `../12-02-dsh-parity/design.md`. This document only
records the phase-specific deltas and the exact contracts to implement.

## 1. Project asset contract

`collectDshTemplates()` must produce:

```text
.agents/skills/<shared workflow + bundled>/SKILL.md
.dsh/skills/phronia-start/SKILL.md
.dsh/skills/phronia-continue/SKILL.md
.dsh/skills/phronia-finish-work/SKILL.md
.dsh/skills/phronia-agent-research/SKILL.md
.dsh/skills/phronia-agent-implement/SKILL.md
.dsh/skills/phronia-agent-check/SKILL.md
.dsh/DSH.md
```

Rules:

- Role skills use `name: phronia-agent-<role>`, `user-invocable: false`, and a
  description that says "child-agent-only; main sessions must not load this".
- Implement/check carry the shared pull-based prelude. Research keeps its
  standalone persistence instructions and does not get the prelude.
- Every role prompt includes a recursion guard: do not spawn another
  implement/check/research role; only the main session dispatches.
- No `.dsh/hooks`, `.dsh/settings.json`, `.dsh/config.toml`, `.dsh/agents`.
- `.agents/skills` output is rendered through the neutral resolver and stays
  byte-identical to other neutral writers.

## 2. Identity precedence

`active_task.py` and `packages/core/src/state/platform/env-tables.ts`:

1. `DSH_PHRONIA_CONTEXT_ID` (plugin-managed, trusted per-execution; Phase 1
   writes it; Phase 0 only reserves the name).
2. `DSH_SHELL == "1"` and `DSH_SESSION_ID` present -> canonical dsh env key.
3. `PHRONIA_CONTEXT_ID` generic override.
4. The rest of the canonical table.

`DSH_SESSION_ID` remains first in `_ENV_SESSION_KEYS` so an untargeted lookup
of a dsh shell launched from Codex resolves `dsh_*`, not `codex_*`.

## 3. Python CLI adapter

Add dsh to the adapter used by channel workers and workflow scripts:

| Method | dsh value |
| --- | --- |
| config dir | `.dsh` |
| agent path | `.dsh/skills/phronia-agent-<role>/SKILL.md` |
| command path | `.dsh/skills/phronia-<name>/SKILL.md` |
| headless | `dsh --profile headless <prompt>` |
| resume | `dsh --profile tui --resume <session>` |
| platform detection | include `.dsh` |

No CLI flags other than the profile and prompt; the roles are loaded by the
in-session sub-agent, not by a CLI agent id.

## 4. Workflow dispatch mode

Generalize the Codex dispatch-mode mechanism:

- `resolve_effective_platform("dsh")`:
  - `platforms.dsh.dispatch_mode` in `.phronia/config.yaml` may be
    `auto|sub-agent|inline`.
  - `auto` (default): `dsh-sub-agent`.
  - `inline`: `dsh-inline`.
  - Invalid values fall back to `auto` with a diagnostic, not a crash.
- `workflow.md`:
  - `[dsh-sub-agent, <subagent platforms>]` block: dispatch
    `phronia-agent-<role>`, child loads one role skill, `Active task:` first.
  - `[dsh-inline, codex-inline, Kilo, Antigravity, Devin]` block: inline.
- `_PLATFORM_MARKER_LABELS`: keep `dsh` -> "DeepSeek Harness" for product
  labels; do not route dispatch blocks through the product label. The
  registry-invariants test must keep a non-empty routing section for dsh.

Phase 0 renders the foreground path only. The Phase 1 evidence flag adds the
background/wait variant.

## 5. Adapter and capability model

- `PROBE_COMMANDS.dsh = { command: "dsh", args: ["--version"] }`.
- `ADAPTERS`: `dsh@v1` (`>=0.1.0-rc.6 <0.2.0`) and `dsh@v2`
  (`>=0.2.0-rc.1 <0.3.0`). No adapter covers `>=0.3.0` or unparsable
  versions -> `unsupported`.
- `ADAPTER_CAPABILITY_OVERRIDES`:
  - `dsh@v1` and `dsh@v2` keep `sessionStart/workflowState/subagentContext/
    shellIdentity` as `none` in Phase 0.
  - `agentDefinitions: native("skills")`.
  - `toolNames.subagent: ["subagent"]` for dsh.
- `CAPABILITIES.dsh.subagentExecution = "parallel"`,
  `subagentWorkspace = "inherited"`, `subagentIdentity = "isolated"`.
- `hookPolicy` stays `inject`.
- `loopControl` stays `full` (rules gate).

## 6. Doctor behavior

Without plugin evidence, `doctor --platform dsh --json` must show:

- adapter `dsh@<v>` with a real harness version when the probe succeeds;
- `context.sessionStart`, `context.subagent`, `context.workflowState`,
  `task.dispatchAdmission` unavailable with the parent matrix reasons;
- `rules.gate` available;
- `subagentExecution` parallel but coordinator still unavailable because the
  workspace is inherited.

## 7. Failure and degradation

- Probe unavailable -> `degraded`, fallback `skills`, not a crash.
- Unknown version -> `unsupported`; do not select the newest shard.
- Role skill missing -> the workflow's foreground inline fallback is used.
- No plugin evidence -> no capability upgrade.

## 8. Tests

- Configurator: role skill names/frontmatter/prelude, no host files, neutral
  byte parity.
- Identity: dsh from Codex, dsh nested shell, generic override precedence.
- CLI adapter: paths, headless, resume, detection.
- Workflow: `dsh-sub-agent` routing; inline override; no empty routing block.
- Platform: probe, shard selection, unknown version, sub-agent dimensions.
- Doctor: baseline features and reasons.

## 9. Exit criteria

All Phase 0 acceptance criteria in the child PRD; no host plugin code; no
regression for other platforms.
