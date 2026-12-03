# Design: dsh plugin is inert outside `.phronia` projects

## Boundary

One new module, `packages/dsh-plugin/src/session-gate.ts`, owns the per-session
fact "this session's working tree has a `.phronia` root". Everything else reads
it. No core or CLI change: this is a host-plugin activation rule.

```
session-gate.ts                 index.ts                    session-env.ts
  sessionIdOf / cwdOf             gate = new Gate(...)        resolve(exec) ->
  SessionProjectGate              preStep -> gate.observe       gate.isPhroniaSession
    observe / rootFor             child  -> gate.observe         ? {env} : {}
    isPhroniaSession              dispatch/wait -> gate
    bounded cache                 dispose -> gate.clear
```

## Gate contract

```ts
export interface SessionProjectGateOptions {
  projectMarkers: readonly string[];
  maxSessions?: number;                    // default 4096
  findRoot?: (cwd: string, markers: readonly string[]) => string | null;
}

export class SessionProjectGate {
  observe(sessionId: string, cwd: string): string | null;
  rootFor(sessionId: string): string | null | undefined;
  isPhroniaSession(sessionId: string, fallbackCwd?: string): boolean;
  clear(): void;
}
```

- `observe` computes the root and caches it, including `null` (a real
  observation, not a miss).
- `rootFor` distinguishes "observed no root" (`null`) from "never observed"
  (`undefined`).
- `isPhroniaSession`:
  1. cached value → boolean;
  2. unobserved + `fallbackCwd` → `observe(...) !== null`;
  3. otherwise `false` (fail closed; a session whose project cannot be proven
     gets no Phronia identity).
- FIFO bound: `observe` deletes an existing key before setting it (refresh
  moves it to the end); when size exceeds `maxSessions`, delete the oldest.
- `findRoot` defaults to `findProjectRoot`; tests inject a stub. No method
  throws.

### Session id / cwd extraction

`sessionIdOf(value)` and `cwdOf(value)` accept the shapes dsh exposes:
`{ agent: { session: { header: { id, cwd } } } }`, the same with
`session.header`, and flat `{ session: { id, cwd } }`. `session-env.ts`
re-exports `sessionIdOf` as `extractSessionId` so existing callers/tests keep
one implementation.

## Wiring

### `agent/pre-step` (index.ts)

```ts
const root = gate.observe(sessionId, cwd);
if (!root) return next?.();
```

Child payloads take the same path before `injectChildFallback`, so child
sessions are observed too. `injectChildFallback` gets
`observeProjectRoot: (sessionId, cwd) => gate.observe(...)`; it uses that
instead of resolving again.

### `phronia_dispatch`

`DispatchDeps` gains `observeProjectRoot?`; the handler calls it with the
parent session id and cwd. This keeps the gate fresh even before the next
pre-step (the dispatch happens inside a step whose pre-step already observed,
so normally a cache hit).

### `phronia_wait`

`WaitDeps` gains `isPhroniaSession?`. At execute start:

```ts
const sessionId = sessionIdOf(rawContext);
if (sessionId && deps.isPhroniaSession) {
  if (!deps.isPhroniaSession(sessionId, cwdOf(rawContext))) {
    return { state: "unavailable", reason: "no .phronia project root was found from the calling session" };
  }
}
```

Absent the dependency (unit tests, older wiring) the existing ledger behavior
is unchanged; the index always provides it.

### Shell environment

```ts
registerSessionEnv(ctx, { gate });
// resolve(execution):
const sessionId = sessionIdOf(execution);
if (!sessionId) return {};
if (!gate.isPhroniaSession(sessionId, cwdOf(execution))) return {};
const key = resolveContextId(sessionId);
return key ? { DSH_PHRONIA_CONTEXT_ID: key } : {};
```

Without a gate the function registers nothing (fail closed), so a future
caller cannot accidentally reintroduce the leak.

## Staleness

`header.cwd` is the session's creation directory (dsh `SessionHeader`), so it
is only a bootstrap fallback. The live answer comes from each
`agent/pre-step` payload's `cwd`. Consequence: a session that moves into (or
out of) a Phronia tree is reclassified on the next user turn; shell calls
between turns use the previous classification. This is documented and accepted
because it avoids polling the filesystem from `shell/env`.

## Tool visibility limitation

dsh's `ToolDefinition` has no per-agent/session visibility predicate, and
`tools/pre-execute` can only deny a call, not remove a schema. `phronia_dispatch`
and `phronia_wait` therefore remain listed in non-Phronia sessions; their
handlers return the explicit no-project result. Removing the schemas would
require a dsh host feature; the plugin must not fake it by registering tools
later (registration is process-wide and would still leak into other sessions).

## Tests

- `session-gate.test.ts` — cache, fallback, fail-closed, eviction, clear,
  extraction helpers (optional-id/cwd shapes).
- `session-env.test.ts` — emits only with a passing gate; header fallback;
  no session id -> `{}`; no gate -> no registration.
- `index.test.ts` — pre-step observes; non-project shell resolve is empty;
  project shell resolve emits the key; disposal clears the gate.
- `wait.test.ts` — gate false -> unavailable; gate absent -> existing ledger
  behavior.
- `subagent`/`dispatch` tests keep their existing no-root cases; add one that
  the injected `observeProjectRoot` is preferred.

## Rollout / rollback

- Plugin-only change; evidence schema untouched.
- Old evidence stays valid. Users get inertness with the next plugin release;
  no CLI/core release is required for this behavior.
- Rollback is deleting the gate wiring: no persisted state.
