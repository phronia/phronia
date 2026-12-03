# PRD: dsh plugin is inert outside `.phronia` projects

## Status

Planning. Subtask of `12-03-dsh-host-facts`.

## Background

`@phronia/dsh` is a profile-scoped Cordis bundle: dsh loads it once per
profile process, and that process may serve sessions from several working
trees. Loading cannot be conditioned on cwd, and must not be: opening a
Phronia project later in the same process has to work.

The correct contract is per-session inertness. Audit of the current surfaces:

| Surface | Outside `.phronia` today |
| --- | --- |
| SessionStart / per-turn injection | inert (`findProjectRoot` -> `next()`) |
| Child first-step injection | inert |
| `tools/pre-execute` admission | inert (native subagent untouched) |
| `phronia_dispatch` | returns `state: "unavailable"` |
| `/phronia-*` commands | "no .phronia project root found" |
| Evidence write | only after a successful bridge call |
| `shell/env` (`DSH_PHRONIA_CONTEXT_ID`) | **emitted for every session** |
| `phronia_wait` | searches the ledger with no project check |

So the plugin is nearly inert already; shell identity is the one real leak,
and `phronia_wait` is semantically unclean. Tool schemas themselves are
profile-level registrations and cannot be hidden per session with the current
dsh `ToolDefinition` API (no per-agent visibility predicate). That limitation
is documented, not worked around.

## Goal

Make "in a Phronia project" a single per-session fact, owned by one module and
consulted by every surface, without changing dsh's profile-scoped load model:

1. A session's project root is observed from the live `agent/pre-step` cwd
   and cached for the session.
2. `shell/env` emits `DSH_PHRONIA_CONTEXT_ID` only when the session is known
   to be in a `.phronia` project.
3. `phronia_wait` returns the same "no project root" answer as the other
   tools.
4. Context injection, child injection, dispatch, and evidence keep their
   existing gates but read the same authority so they cannot disagree.
5. No per-cwd dynamic unload; a non-Phronia session and a Phronia session can
   coexist in one profile process.

## Users and scenarios

- A user opens a session in an unrelated repository: no Phronia context, no
  `DSH_PHRONIA_CONTEXT_ID` in shell calls, no evidence file, and tools that
  are called answer with one clear "no .phronia project root" reason.
- The same user opens a Phronia project in another session of the same
  profile: context injection, shell identity, dispatch, and wait all work.
- A session starts in `/tmp` and later switches into a Phronia project: the
  next turn's pre-step refreshes the gate, so subsequent injections and shell
  calls see the project.
- A child agent runs in a Phronia project: its shell calls also receive the
  context key.

## Requirements

### R1. One per-session authority

- New `packages/dsh-plugin/src/session-gate.ts` owns:
  - `sessionIdOf(value)` and `cwdOf(value)` extraction helpers for host
    execution/context shapes (`agent.session.header.id/cwd`, `session...`);
  - `SessionProjectGate` with:
    - `observe(sessionId, cwd): string | null` — compute the root with
      `findProjectRoot(cwd, markers)`, store it (including `null`), return it;
    - `rootFor(sessionId): string | null | undefined` — cached value;
      `undefined` means "not observed";
    - `isPhroniaSession(sessionId, fallbackCwd?)` — cached answer wins; when
      unobserved, use `fallbackCwd` once and cache; when neither exists,
      return `false` (fail closed / inert);
    - bounded FIFO cache (default 4096 sessions) so long-lived profiles do not
      grow without limit; `clear()` for plugin disposal.
- `findProjectRoot` is injectable for tests. The gate never throws.

### R2. Surfaces read the gate

- `agent/pre-step` (main and child): replace the direct `findProjectRoot`
  call with `gate.observe(sessionId, cwd)`.
- `injectChildFallback`: accept an `observeProjectRoot` dependency; when
  present, use it instead of a second resolution so child and parent share
  one answer.
- `phronia_dispatch`: accept the same dependency and use it for its session.
- `phronia_wait`: accept `isPhroniaSession`; if the calling session is not in
  a project, return
  `{ state: "unavailable", reason: "no .phronia project root was found from the calling session" }`
  before touching the ledger.
- `shell/env`: accept the gate; `resolve(execution)` returns `{}` unless the
  session is a Phronia session. When the session is unobserved, it may use
  `execution.agent.session.header.cwd` as the one fallback.
- Evidence remains written only where a root exists (no change needed, but
  the gate now guarantees a single source).

### R3. Staleness semantics

- The cache is the last answer from `agent/pre-step`, which carries the live
  cwd each turn. A shell call between turns uses that answer.
- A session that started outside a project and later moves in stays inert
  until the next pre-step observes the new cwd; the next pre-step refreshes
  the cache. `header.cwd` is creation-time metadata and is used only when the
  gate has never observed the session.
- A cached `null` is never replaced by a stale header fallback.

### R4. Explicit non-goal: load-time gating

- Do not conditionally import/unload the bundle by cwd, and do not gate tool
  registration: a profile process serves multiple workspaces and dsh has no
  per-agent tool visibility predicate. The plugin may be listed in every
  session; it must simply do nothing outside `.phronia`.

### R5. Tests and docs

- Gate unit tests: observe project / non-project, cache precedence, fallback
  when unobserved, no-cwd fail closed, eviction, clear.
- Shell env: project session emits the key; non-project or unknown emits
  `{}`; header fallback works only when unobserved.
- Injection: a non-project pre-step does not inject and records `null`; a
  later project turn injects.
- `phronia_wait`: unavailable outside a project; existing behavior inside.
- Update `DSH.md` and `spec-delta.md` (activation semantics + the known
  tool-schema limitation).

## Acceptance criteria

- In a session whose cwd has no `.phronia`: no `phronia` context injection, no
  `DSH_PHRONIA_CONTEXT_ID` in `env`, no evidence file, and
  `phronia_dispatch` / `phronia_wait` return the no-project reason.
- In a `.phronia` project: injection, shell identity, dispatch, and wait keep
  working, including for child sessions.
- A session that starts outside and moves into a project becomes active on the
  next turn.
- `pnpm --filter @phronia/dsh test`, typecheck, and lint pass; core/CLI suites
  stay green after the plugin build.
