# DeepSeek Harness host surface (plugin-first)

Date: 2026-12-02
Primary source: `github.com/deepseek-ai/deepseek-harness` (default branch
`master`), its `docs/architecture.md`, `docs/subsystems/*`, and the
`dsh-trellis` companion plugin (`github.com/SajoLuo/dsh-trellis`, MIT).

## Product architecture

- dsh is built on Cordis and is explicitly "everything is a plugin".
- A running dsh is a plugin tree composed at boot from ordered layers:
  profile bundles -> profile `cordis.patch.yml` -> home patch -> `--patch`
  overlays.
- A **profile** is a named composition stored in the Harness home; `web`,
  `headless`, `tui`, `desktop`, `sdk`, `sdk-minimal`, and `acp` ship as
  templates.
- A **bundle** is a distribution format: `package.json` `dsh.bundle.patch`
  points at a patch file; `dsh.profile` lists a profile's bundles.
- Plugins are installed per profile:
  `dsh plugin --profile <name> add <package>`. `dsh plugin --profile <name>
  update <package>` updates. Each profile used by the user must be installed
  separately.
- `--patch <file>` loads a per-invocation overlay. The docs note that a patch
  contributes configuration but does not change the profile directory from
  which module paths resolve. This makes a project-local patch usable only
  with a project-local plugin that has no unresolved bare imports, so it is
  a fallback, not the primary install path.
- There is no project-level plugin installation command. `dsh init --dsh`
  must never silently write the user's profile.

## Skills

Local provider priority:

| Rank | Source | Root |
| --- | --- | --- |
| 100 | `project-dsh` | `<projectRoot>/.dsh/skills` |
| 200 | `project-agents` | `<projectRoot>/.agents/skills` |
| 300 | custom | configured dirs |
| 400 | `user-dsh` | `<dshHome>/skills` |
| 500 | `user-agents` | `<agentsHome>/skills` |
| 600 | bundled | configured root |

Project root is the nearest ancestor containing `.git` (or cwd without one).
Skill names are kebab-case. Directory bundles (`<name>/SKILL.md`) and flat
`<name>.md` both work. Frontmatter supports `modelInvocable` and
`userInvocable`, which maps directly to Phronia's child-only role skills.

## Plugin API surface (Cordis)

A plugin is a TypeScript/JavaScript module exporting `apply(ctx)` (function,
object, or class form). `inject` lists required services. Registrations are
effects and unwind on unload. Relevant services:

- `tools` / `ctx.tools.register(defineTool(...))`
- `commands` / `ctx.commands.register({ name, description, handler, ... })`
- `shellEnv` / `ctx.shellEnv.register({ name, variables, resolve(execution) })`
- `subagents`
- `sessionProjections`
- `sessions`, `agents`, `llm`, `systemPrompt`, `workspaceRegistry`

Relevant Cordis events:

- `agent/pre-step` — waterfall `(payload, next)`; `payload` includes `agent`,
  `messages`, `step`, `signal`. dsh-trellis uses this for per-turn breadcrumb
  composition and inbox prepend/replace.
- `subagent/end` — child settlement; carries run/provider/output-block
  metadata and timestamps.
- `agent/disposed` — cancellation cleanup.
- `user/message`, `tools/result`, `session/event` — observation.

Durable session event types (`turn/*`, `step/*`, `tool/call`, `tool/result`,
`compaction/*`) are observed through `session/event`, not same-named Cordis
events.

## Tool execution pipeline

`tools/pre-execute` is a waterfall with typed `PreToolDecision`:

- `{ kind: "allow" }`
- `{ kind: "deny", reason, info? }`
- `{ kind: "cancel" }`
- `{ kind: "ask", reason?, displayReason? }` (approval)

`additionalContexts` belongs to post-tool decisions (`accept` / `block`), not
to pre-tool. Pre-tool can deny, cancel, or ask, but it cannot attach context or
rewrite arguments.

Guards are a final monotonic pre-dispatch policy: they can only reduce
permission. Arguments cannot be rewritten because history, audit, UI, and
execution must agree. This means Phronia cannot rewrite a sub-agent prompt the
way ZCode's `updatedInput.prompt` does. It can:

- deny or require approval for a dispatch, and
- push task context at the child's first `agent/pre-step` instead of attaching
  it to the dispatch call.

That is functionally equivalent for workflow enforcement, with a different
transport shape.

## Sub-agent API

- Native continuable local children, plus external backends.
- `SubagentStartRequest` supports `cwd`, `agentPreset`, `prompt`, `parent`,
  `signal`, optional model overrides.
- `SubagentActivation` exposes `childId`, `name`, `result`, `dispose()`.
- Version drift is real: `0.2.1-alpha.2` removed `run_in_background`; later
  releases add control tools and native notification/yield paths. The plugin
  must not assume one shape.

## Commands

Human commands are plugin-owned. `ctx.commands.register` returns UI text and
does not create a model message unless the handler does. `recordInput: false`
keeps empty command invocations out of the durable log. Session-boundary
rituals (start/continue/finish-work) remain skills; commands are utility
surfaces only.

## Reference plugin: dsh-trellis

- Package `dsh-trellis` (MIT), zero runtime dependencies, optional peer deps on
  `@deepseek-ai/*`, `dsh.bundle.patch` -> `cordis.patch.yml` with one insert.
- `inject = ["commands", "shellEnv", "subagents", "tools",
  "sessionProjections"]`.
- `agent/pre-step` composes a `<system-reminder>` breadcrumb with a digest,
  dedupes against a projection, prepends to the step-1 inbox, and strips
  stale entries.
- `shellEnv.register` emits a managed `DSH_TRELLIS_CONTEXT_ID` from the native
  session id.
- `trellis_wait` waits for `subagent/end`; fail-closed on `error`,
  `max-tokens`, `refusal`, and unknown reasons.
- `/trellis-status`, `/trellis-finish`, `/trellis-doctor` are read-only
  commands; doctor can repair template drift.
- Web settings panel is optional client code; not required for headless/web
  core behavior.

## Version and compatibility facts

- dsh is a developer preview: breaking changes are expected.
- Verified plugin peer ranges cover 0.1.0-rc.6 through 0.2.2-rc.5 and
  0.2.3-alpha.2, with explicit upper bounds per branch.
- `engines.dsh` is checked first by newer hosts; npm `peerDependencies` are
  the fallback.
- `@deepseek-ai/dsh-session-projection` is required for `sessionProjections`;
  custom minimal profiles may not assemble it, so the plugin must degrade when
  a service is absent rather than assuming a direct-history fallback.
- `@deepseek-ai/dsh-tool-executor-*` is chosen by the host; a plugin registers
  tools but must not switch execution modes.

## Design implications for Phronia

1. The only parity path is a profile-scoped Cordis plugin. Project assets are
   necessary but not sufficient.
2. Keep the plugin thin: it maps dsh events to the existing
   `ContextRequest`/`ContextResponse` contract; it must not reimplement
   workflow logic.
3. Model dsh versions as adapter shards, not a single boolean. Unknown
   versions fail closed.
4. Make plugin presence and capability explicit through a handshake; never
   infer it from a file existing.
5. Never auto-install into a profile from `phronia init`; provide an explicit
   `phronia dsh install` command and detect the result in `doctor`.
