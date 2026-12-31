# DSH 0.4 host compatibility design

## Observed host contract

Evidence comes from the installed packages under `@deepseek-ai/*` at version
`0.4.0-rc.2`:

- `dsh-subagent/src/index.ts` still exposes `startActivation(spec)` and returns
  `{ childId, name, result, dispose }`; `subagent/end` still carries
  `SubagentRunEndInfo` with `id`, `parentSessionId`, and `stopReason`.
- `dsh-commands/src/index.ts` calls handlers with a `CommandInvocation`
  (`rawInput`, `agent`, `attachments`, `signal`, `commandId`) and validates
  the return value as `{ kind: "success" | "error", text?: string }`.
- `dsh-agent-loop/src/agent.ts` dispatches `agent/pre-step` and injects the
  subject through `agentEvents`; the decision remains `{ kind: "enter",
  messages }` or `{ kind: "reject" }`.
- The working directory is a projection owned by `dsh-working-directory`.
  Its `get(session)` accessor is the authoritative live directory; the Session
  header only stores creation metadata.
- `dsh-session` exposes `deriveMessages()` for the current visible model
  history. `dsh-session-projection` no longer supplies the plugin's old
  `has(sessionId, marker)` / `get(sessionId)` shortcuts.
- `dsh-tools` uses `ToolExecution.arguments` and scope-filtered dispatch. The
  existing structural readers already accept `arguments`; the public
  `tools.register` / `allow|deny|ask` shape remains valid.

## Change boundary

The smallest behavior gap is one versioned adapter generation plus the few
host surfaces whose payload/result changed:

1. `packages/dsh-plugin/src/compat.ts` — add a v3 shard for the verified
   `>=0.4.0-rc.2 <0.5.0-0` range and make adapter lookup reject versions below
   a shard's prerelease lower bound. Record v3 background and command-envelope
   capabilities in the existing compatibility tables.
2. `packages/core/src/platform/registry.ts` and `capabilities.ts` — register
   the matching `dsh@v3` shard/profile so adapter selection, evidence, and
   doctor agree with the plugin. Core originates these declarations; the
   plugin mirrors them structurally.
3. `packages/dsh-plugin/src/payload.ts`, `session-gate.ts`, `index.ts`,
   `dispatch.ts`, `subagent.ts`, `session-env.ts`, `commands.ts` — resolve the
   live cwd through an optional `workingDirectory` host service, with the old
   payload/header fallback. Pass structured command results only on the v3
   host path.
4. `packages/dsh-plugin/src/index.ts`, `messages.ts` — read settled/current
   history from `agent.session.deriveMessages()` when present; keep legacy
   projection has/get support for older hosts.
5. Tests, matrix/documentation templates, and contract fixtures mirror the
   new shard. V1/V2 fixtures and behavior remain.

## Decisions and fail-closed rules

- **Generation isolation:** v3 starts at 0.4.0-rc.2 and ends before 0.5.0-0.
  This task does not certify 0.3 or 0.4 prereleases older than the installed
  runtime. A version outside every core range stays `unsupported`/`unknown`.
- **Structural compatibility:** no `@deepseek-ai/*` runtime import or peer
  dependency is introduced. Optional services are discovered structurally;
  an unavailable newer service falls back to the last verified field and never
  invents a cwd or success state.
- **Commands:** existing command bodies continue returning text. On v3,
  registration wraps text as `{ kind: "success", text }`; explicitly shaped
  `{ kind: "success" | "error", text }` values pass through. Older hosts keep
  receiving strings. The v3 invocation reader also parses `rawInput`.
- **Compaction visibility:** a session with `deriveMessages` is searched for
  the Phronia marker. Legacy `has/get` services are fallback only. If the
  history cannot be inspected, the result stays unknown rather than asserting
  compaction.
- **No behavior rewrite:** dispatch admission, child context injection, wait
  settlement, and evidence schemas are not redesigned. The v3 shard is used
  only after the actual host contract above is verified.

## Rollout and rollback

The change is source-only in the Phronia monorepo. Build outputs and manifest
engines are updated in place; no package is published. Rollback is reverting
the source/test/doc changes (keeping the pre-existing task metadata change
separate). The old v1/v2 shards stay as the rollback compatibility target.

## Not in this task

- No implementation of a new DSH host API generation beyond 0.4.
- No change to Phronia's task/context semantics, workflow prompt text, or
  `PLUGIN_API_VERSION` / context/evidence schema versions.
- No commit, push, npm publication, or edit of the packaged host.
