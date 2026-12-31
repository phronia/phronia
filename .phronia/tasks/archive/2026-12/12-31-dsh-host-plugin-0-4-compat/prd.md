# Update DSH host plugin compatibility to 0.4

## Goal

Make the published Phronia DSH plugin compatible with DeepSeek Harness
0.4.0-rc.2, preserving the already supported adapter generations and proving
the new generation against the installed host's contracts.

## Requirements

- Declare a new adapter generation for the verified DSH 0.4 surface without
  claiming unverified 0.3 releases.
- Allow `@phronia/dsh` to load on the running 0.4.0-rc.2 runtime; keep the
  engine range equal to the union of Phronia's registered DSH shard ranges.
- Keep v1/v2 behavior intact while adapting command results, session
  projection checks, and working-directory lookup to the 0.4 contracts.
- Keep capability evidence fail-closed: unsupported versions do not select the
  new shard, and a malformed event never becomes a successful settlement.
- Do not edit packaged host files, create a commit, or publish a package.

## Acceptance Criteria

- [x] `dsh@v3` covers only the verified 0.4 range; 0.3 and 0.5+ remain
  unsupported by adapter selection.
- [x] The plugin manifest's `engines.dsh` accepts the running 0.4.0-rc.2 and
  its accepted-version set equals the union of all DSH adapter shards.
- [x] A 0.4 command handler receives `rawInput` and returns a structured
  success/error result while older generations still receive their text result.
- [x] Session compaction marker checks use the live session view when the
  legacy projection `has/get` helpers are absent.
- [x] Cwd-dependent plugin surfaces prefer the 0.4 `workingDirectory` service
  for a live session and retain the header fallback on older hosts.
- [x] Unit tests cover v3 success, fail-closed versions, command envelopes,
  live cwd, and compaction visibility; package build/typecheck/lint/tests pass.
- [x] Installed-host verification records which host packages and operations
  were actually exercised, or names a concrete runtime limitation.

## Constraints

- 0.4 is a prerelease. Requirements include the running prerelease in their
  lower bound and do not treat 0.4.0-alpha releases as verified.
- No new runtime dependencies: the host plugin remains structurally typed so
  one artifact supports all declared generations.
