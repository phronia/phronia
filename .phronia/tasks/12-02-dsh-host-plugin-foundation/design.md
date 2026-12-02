# Design: dsh host plugin foundation (Phase 1)

Inherits the parent design `../12-02-dsh-parity/design.md` (sections 3-5,
6.1, 6.3, 6.5, 7-12, 15-17). This document records the Phase 1 deltas.

## 1. Package boundary

New workspace package `packages/dsh-plugin`, published as `@phronia/dsh`.

```text
packages/dsh-plugin/
  package.json
  cordis.patch.yml
  tsconfig.json
  src/index.ts
  src/config.ts
  src/compat.ts
  src/context-bridge.ts
  src/messages.ts
  src/session-env.ts
  src/handshake.ts
  src/commands-install-note.ts   # optional diagnostics only
  test/
```

Build target: `lib/` via `tsc` (ESM). No runtime `dependencies`. `@deepseek-ai/*`
are optional peers. `files` includes `lib` and `cordis.patch.yml`.

`package.json` essentials:

```json
{
  "name": "@phronia/dsh",
  "version": "<lockstep>",
  "type": "module",
  "main": "./lib/index.js",
  "exports": { ".": "./lib/index.js", "./package.json": "./package.json" },
  "files": ["lib", "cordis.patch.yml"],
  "dsh": { "manifestVersion": 1, "bundle": { "patch": "cordis.patch.yml" } },
  "engines": { "dsh": ">=0.1.0-rc.6 <0.3.0" }
}
```

`cordis.patch.yml`:

```yaml
- insert:
    - id: phronia-dsh
      name: "@phronia/dsh"
```

## 2. Plugin lifecycle

`apply(ctx, config)`:

- Resolve config once; expose `enabled`.
- Register only the capabilities the host provides:
  - `shellEnv` -> session identity (required for Phase 1).
  - `agent/pre-step` -> context injection (required for Phase 1).
  - `sessionProjections` -> optional dedupe/visibility.
- Do not declare `commands`, `tools`, or `subagents` as required in Phase 1;
  Phase 2 adds them. Declaring them now would keep the plugin PENDING on
  profiles that do not load those services.
- Every registration is an effect and unwinds on unload.
- A missing optional service degrades with one diagnostic; it does not fail
  plugin load.

## 3. Context bridge

Inputs: the current agent's session header (id, cwd/origin), the step messages,
the plugin config, and the project root.

Resolution:

1. `PHRONIA_CLI_PATH` if set.
2. Project `<root>/node_modules/.bin/phronia`.
3. `phronia` on PATH.
4. If none: diagnostic; disable injection for the session.

Invocation:

- `execFile(cli, ["context", "--event", event, "--platform", "dsh", "--project-root", root, "--input", "-", "--json"], ...)`.
- stdin: the raw harness payload. The CLI constructs the `ContextRequest`
  from the flags and payload; the plugin builds a request-shaped object
  internally only for its own event/platform/session facts.
- env: scrubbed copy of `process.env`; no secrets added.
- cwd: project root.
- timeout: bounded (e.g. 15s); abort on plugin unload or turn signal.
- stdout: parse JSON; reject an unknown `schemaVersion`.
- `projectRoot`: nearest ancestor containing `.phronia`; never guess outside.

The plugin does NOT call `phronia hook` (that path is ZCode-specific) and does
NOT import `@phronia/core` at runtime. The versioned JSON contract is the
boundary.

### Request shape

The request-shaped object the plugin builds for its own facts:

```ts
{
  schemaVersion: 1,
  event: "session-start" | "user-prompt",
  platform: { id: "dsh", harnessVersion, adapterId },
  projectRoot,
  input: { native: "dsh payload" },
  hints: {
    sessionId,
    cwd,
    agentType: undefined,
    allowSingleSessionFallback: false
  }
}
```

`adapterId` is derived only from an explicit `harnessVersion` config override
and the plugin's compat matrix. No env-name guessing: unknown -> omit the
adapter, record `dsh@unknown` in evidence, and let core fail closed.

## 4. Injection

- Step 1 on a main session -> `session-start`; later steps -> `user-prompt`.
- Do not inject into subagent sessions in Phase 1; Phase 2 adds child context.
- Render each `ContextBlock.text` into a `<system-reminder>` message with the
  same escaping rules as the ZCode/dsh-trellis pattern. Include a source marker
  and digest.
- Dedupe:
  - compute a digest over the ordered block texts + task path + status;
  - keep the last injected digest per agent/session;
  - skip when unchanged;
  - when `sessionProjections` is available, use it to detect that a prior
    breadcrumb is no longer visible (compaction) and re-inject;
  - without projections, re-inject on a new turn only if the digest changed.
- Step-1 inbox handling: prefer the host's inbox prepend/replace API when
  available; otherwise insert into the decision messages.
- On failure: one diagnostic per session; no turn failure; no silent success.

## 5. Shell identity

`ctx.shellEnv.register({ name: "phronia-dsh-session", variables: { DSH_PHRONIA_CONTEXT_ID: {...} }, resolve(execution) { ... } })`.

- Derive the key from `execution.agent.session.header.id`.
- Sanitize to a stable `dsh_<sanitized>` key; hash long ids.
- Empty/absent id -> return `{}`; the core falls back to `DSH_SESSION_ID`.
- The core resolves `DSH_PHRONIA_CONTEXT_ID` before `PHRONIA_CONTEXT_ID` for
  dsh shells (already implemented in Phase 0).

## 6. Handshake evidence

Write `.phronia/.runtime/harness/dsh.plugin.json` only when a `.phronia` root
exists. Schema v1:

```json
{
  "schemaVersion": 1,
  "platform": "dsh",
  "adapterId": "dsh@v2",
  "harnessVersion": "0.2.x",
  "projectRoot": "/abs",
  "plugin": { "id": "@phronia/dsh", "version": "x", "apiVersion": "1", "contextSchemaVersion": 1 },
  "events": ["agent/pre-step", "shell/env"],
  "capabilities": {
    "sessionStart": true,
    "workflowState": true,
    "subagentContext": false,
    "dispatchAdmission": "inject",
    "shellIdentity": true,
    "wait": false,
    "commands": false,
    "subagentBackground": "unknown"
  },
  "at": "ISO"
}
```

- Write on first successful context call and when capabilities change.
- No prompt/task text, no secrets.
- Atomic write (`writeFile` to temp + rename) to avoid partial JSON.
- A handshake from a different adapter than the selected one is schema drift;
  the plugin still writes facts, the reader flags it.

## 7. Core evidence overlay

Add to `packages/core/src/platform`:

- `RuntimeHostEvidence` type and `readHostEvidence(root, platform)`.
- `resolveCapabilities(platform, adapterId, evidence?)`:
  - base `capabilitiesFor`;
  - `agent/pre-step` -> `sessionStart`/`workflowState` = plugin mechanism;
  - `shell/env` -> `shellIdentity` = config mechanism;
  - no `tools/pre-execute` yet -> `subagentContext` stays `none`,
    `hookPolicy` stays `inject`;
  - no evidence -> no upgrade.
- `featureStatus(platform, feature, { adapterId?, evidence? })` returns the
  reason "requires @phronia/dsh <event>" when evidence is absent.
- `doctor` reads the evidence and reports:
  - plugin installed/absent, version, evidence age;
  - adapter vs handshake mismatch -> `schema-drift`;
  - feature availability from the overlay.

Keep the static `CAPABILITIES` fail-closed. Do not mutate it.

## 8. CLI lifecycle commands

- `phronia dsh install --profile <name> [--profile <name>] [--dry-run] [--force]`
  - resolve `dsh`;
  - run `dsh plugin --profile <p> add @phronia/dsh`;
  - idempotent: installed -> update/verify;
  - print restart instructions;
  - never invoked by `init` unless `--with-dsh-plugin`.
- `phronia dsh status [--json]`
  - read the project evidence;
  - optionally query `dsh plugin list` when available;
  - report plugin version, adapter, harness, events, age.
- `phronia init --dsh` prints the install command; `--with-dsh-plugin` opts
  into running it.
- `phronia update` reminds when the evidence plugin version is older than the
  installed package.

No command writes the user profile except `install`/`update`/`uninstall`.

## 9. Failure and degradation

| Failure | Behavior |
| --- | --- |
| CLI missing | one diagnostic, injection disabled for the session |
| CLI timeout | one diagnostic, skip this turn |
| Invalid JSON / schema mismatch | no injection, doctor shows the mismatch |
| No `.phronia` root | plugin loads, no injection, no handshake |
| `sessionProjections` absent | digest-only dedupe |
| shellEnv absent | no identity contribution; core falls back to `DSH_SESSION_ID` |
| handshake write fails | log once; injection continues; doctor shows no evidence |

## 10. Testing

- Fake Cordis context with `on`, `shellEnv.register`, optional
  `sessionProjections`.
- Context bridge: argument construction, stdin JSON, scrubbed env, timeout,
  invalid schema.
- Messages: block rendering, digest, dedupe, compaction re-inject.
- Shell env: sanitized/hashed ids, empty id.
- Handshake: atomic write, schema, no prompt text, adapter mismatch.
- Core: evidence reader, overlay, featureStatus reasons, doctor JSON.
- CLI: install dry-run, status, init flags; no profile writes from init.
- Golden: `phronia context` session-start/user-prompt for dsh.

## 11. Exit criteria

- With evidence, sessionStart/workflowState/shellIdentity are available;
  without it, all three are unavailable with an install reason.
- `init` writes no profile; `dsh install` is idempotent.
- Handshake schema drift is visible.
- No plugin runtime dependency; no core/CLI dependency on `@phronia/dsh`.
- All Phase 1 tests pass; no regression.
