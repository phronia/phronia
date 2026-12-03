# Implement: dsh plugin is inert outside `.phronia` projects

## Checklist

### Gate module

- [x] `packages/dsh-plugin/src/session-gate.ts`:
  - `sessionIdOf(value)`, `cwdOf(value)`;
  - `SessionProjectGate` (`observe`, `rootFor`, `isPhroniaSession`, `clear`);
  - FIFO cap, injectable `findRoot`, never throws.

### Surfacing

- [x] `index.ts`: create one gate from `resolved.projectMarkers`; `dispose`
  clears it.
- [x] `index.ts` pre-step: `gate.observe(sessionId, cwd)` for main and child;
  child fallback receives `observeProjectRoot`.
- [x] `subagent.ts`: `injectChildFallback` deps gain `observeProjectRoot?`;
  prefer it over direct `findProjectRoot`.
- [x] `dispatch.ts`: `DispatchDeps` gains `observeProjectRoot?`; handler uses
  it.
- [x] `wait.ts`: `WaitDeps` gains `isPhroniaSession?`; execute returns the
  no-project result before ledger work.
- [x] `session-env.ts`: `registerSessionEnv(ctx, { gate })`; resolve gates on
  `isPhroniaSession` with `cwdOf(execution)` as bootstrap fallback; no gate ->
  no registration. Re-export `sessionIdOf` as `extractSessionId`.

### Tests

- [x] `test/session-gate.test.ts` (new): project/non-project observe, null
  cache beats fallback, unknown + fallback, no cwd fail closed, eviction,
  clear, extraction shapes.
- [x] `test/session-env.test.ts`: gate pass/fail, header fallback, missing id,
  no gate.
- [x] `test/index.test.ts`: project shell resolve emits; non-project/unknown
  emits nothing; pre-step observes non-project as null.
- [x] `test/wait.test.ts`: gate false -> unavailable; gate absent -> existing.
- [x] `subagent`/`dispatch`: injected observer wins over `findProjectRoot`.

### Docs / spec

- [x] `packages/cli/src/templates/dsh/DSH.md`: one paragraph: inert outside
  `.phronia`; tool schemas remain profile-level (dsh limitation).
- [x] Subtask `spec-delta.md`: activation semantics for the plugin section.

## Validation

```bash
pnpm --filter @phronia/dsh typecheck
pnpm --filter @phronia/dsh lint
pnpm --filter @phronia/dsh test
pnpm --filter @phronia/dsh build
```

Manual (after a plugin release / local link):
- non-project session: `env | grep DSH_PHRONIA` -> empty; no injection; no
  evidence; `phronia_wait` -> no-project reason.
- project session: injection + `DSH_PHRONIA_CONTEXT_ID` unchanged.

## Review gates

- No surface computes a project root independently of the gate (except the
  gate itself).
- Evidence schema and CLI/core untouched.
- No load-time gating, no per-agent tool registration.
- Fail closed when the session's project cannot be proven.

## Outcome

- New `session-gate.ts`: `SessionProjectGate` (observe/rootFor/isPhroniaSession,
  FIFO-bound, injectable resolver) plus strict `sessionIdOf` / `cwdOf`.
- One gate instance in `apply`; pre-step observes main and child sessions,
  child fallback and `phronia_dispatch` prefer the gate, `phronia_wait`
  returns the no-project reason before ledger work, and `shell/env` emits
  `DSH_PHRONIA_CONTEXT_ID` only for a gated session.
- Commands now use the strict session cwd; no surface falls back to
  `process.cwd()` for project classification.
- Docs: DSH template activation paragraph; spec intent in `spec-delta.md`.
- Verified: `@phronia/dsh` 147 tests, typecheck, lint, build. Core/CLI were not
  touched by this subtask.
- Not done: version bump / publish; users get the behavior with the next
  `@phronia/dsh` release (or a local link for verification).
