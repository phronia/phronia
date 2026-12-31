# Spec delta

## Target files

- `.phronia/spec/cli/backend/adapter-generations.md`
- `.phronia/spec/cli/backend/platform-integration.md`

## Intended changes

1. Add `dsh@v3` to the DSH adapter matrix with the verified range
   `>=0.4.0-rc.2 <0.5.0-0`. Document that upper bounds use `-0` to exclude
   prereleases of the next unsupported minor under `includePrerelease`,
   while `dsh@v1`/`dsh@v2` behavior remains unchanged,
   `0.3.x` remains intentionally unsupported, and `engines.dsh` is the union
   of all three shard ranges.
2. Extend the DSH generation table with the v3 compatibility facts:
   `CommandInvocation.rawInput` plus structured `CommandResult` envelopes,
   `workingDirectory.get(session)` for live cwd, `Session.deriveMessages()` for
   compaction visibility, and `session.header.origin === "subagent"` plus
   `header.parentSession` for child classification and lineage.
3. Record that core range matching is prerelease-aware and supports `||`
   alternation, so an engine check and adapter selection cannot accidentally
   accept a prerelease below a shard's verified lower bound.
4. Extend contract replay coverage to `dsh-v3-{session-start,user-prompt,
   subagent-spawn,pre-shell}` fixtures.
5. Record that DSH 0.4 wraps a child's initial task in an attributed relay
   message; child role/task derivation must strip that synthetic prefix so it
   can reuse the admission-time plan instead of creating an empty context.
6. Note that an unknown runtime version keeps command result adaptation
   runtime-detected from the 0.4 invocation shape, rather than assuming the
   older string-only handler contract.

## Rationale

Installed `0.4.0-rc.2` changed command result handling, moved live working
directory resolution into a service, changed subagent header lineage fields,
and no longer exposes the plugin's legacy session projection lookup helpers.
Keeping these differences in the v3 generation avoids claiming compatibility
with unverified 0.3/0.5 releases and keeps v1/v2 behavior unchanged.

## Verification

- `pnpm --filter @phronia/dsh test`: 159 tests passed.
- `pnpm --filter @phronia/dsh typecheck` and `lint`: passed.
- Full core suite (996 tests passed, 1 skipped), isolated CLI DSH tests
  (67 tests), and contract replay (17 tests including four v3 fixtures) passed.
- A real 0.4.0-rc.2 headless launch loaded the built plugin, produced v3
  runtime evidence with all registered surfaces, and stopped at the missing
  `DEEPSEEK_API_KEY` before a model reply; no model-driven E2E assertion is
  claimed.
