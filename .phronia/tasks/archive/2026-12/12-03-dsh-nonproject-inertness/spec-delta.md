# Spec delta: dsh plugin activation boundary

Intent for Phase 3.3. Sync through `phronia task spec plan|commit` after
integration; do not commit `.phronia/spec/**` from this code task.

## Target files

- .phronia/spec/cli/backend/adapter-generations.md

## `.phronia/spec/cli/backend/adapter-generations.md`

Add a **Host-plugin activation** subsection:

- dsh loads host plugin bundles per profile, not per workspace. A profile
  process may serve sessions from different working trees, so activation is a
  per-session property, never a load-time or cwd-based import decision.
- The plugin owns one `SessionProjectGate`:
  - `agent/pre-step` observes the live session cwd each turn and caches the
    root (including `null`);
  - `shell/env` and `phronia_wait` consume the cached answer; an unobserved
    session may use `session.header.cwd` once (creation-time metadata), then
    caches it;
  - no observation and no cwd means "not a Phronia session" (fail closed);
  - the cache is FIFO-bounded and cleared with the plugin.
- Surfaces must read this one authority instead of resolving the root
  independently: pre-step injection, child first-step injection,
  `phronia_dispatch`, `phronia_wait`, `/phronia-*` commands, evidence writes,
  and `DSH_PHRONIA_CONTEXT_ID`.
- Outside a `.phronia` project the observable contract is:
  - no session/per-turn injection and no evidence file;
  - no `DSH_PHRONIA_CONTEXT_ID` in managed shells;
  - dispatch and wait return a structured "no .phronia project root" result;
  - `/phronia-*` commands return the same reason;
  - native subagent dispatch is untouched (admission does not intercept).
- Tool schemas (`phronia_dispatch`, `phronia_wait`) remain registered for the
  whole profile because dsh's `ToolDefinition` has no per-agent visibility
  predicate. Handlers are inert/structured-error outside a project. Do not
  simulate hiding by late registration: registration is process-wide.
- A session that starts outside a project and later moves into one is
  reclassified on the next `agent/pre-step`; shell calls between turns use the
  previous classification until then.
- `header.cwd` is creation-time metadata, never the live cwd. It is a
  bootstrap fallback only; a cached `null` must not be overridden by it.

## Cross-reference

The parent task (`12-03-dsh-host-facts`) spec-delta covers the harness-version
identity rules; this delta covers the activation boundary. Keep them separate
when syncing.
