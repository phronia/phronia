#!/usr/bin/env node
/**
 * Gated real-host E2E for the `@phronia/dsh` plugin.
 *
 * This is evidence, not a replacement for the fake-host unit tests. It is
 * never part of `pnpm test` (the vitest include is `test/**\/*.test.ts` and this
 * file lives under `e2e/`). Run it explicitly:
 *
 *   DSH_E2E=1 pnpm --filter @phronia/dsh test:e2e
 *
 * Behavior:
 *   - `DSH_E2E` unset/0        -> skip with a printed reason, exit 0.
 *   - `DSH_E2E=1`, `dsh` absent -> skip with a printed reason, exit 0 unless
 *                                  `DSH_E2E_REQUIRED=1`, which fails.
 *   - `DSH_E2E_REQUIRED=1` alone implies `DSH_E2E=1`; a missing host then
 *                                  fails so CI can require the harness.
 *   - `DSH_E2E=1`, `dsh` present -> temp `HOME` + `DSH_HOME`, temp project,
 *                                   local `file:` install into the `headless`
 *                                   profile, scripted headless sessions, and
 *                                   assertions over decompressed session data.
 *
 * Scenarios:
 *   A. main context injection.
 *   B. `phronia_dispatch` on a planning task -> denied before any child.
 *   C. `phronia_dispatch` -> child context + role skill -> `phronia_wait`
 *      called after settlement returns `completed` from the ledger.
 *   D. `phronia_wait` on an unknown child -> fail closed, no timeout.
 *
 * Assertions read model/child output and decompressed `.zstd` session logs,
 * never a compressed transcript. No network by default: the plugin install
 * uses `file:<abs>`, and the host must already be on PATH. The harness fails
 * loudly when the host produces no marker for a claimed path; it never treats
 * a missing transcript as a pass.
 */

import { spawnSync } from "node:child_process";
import zlib from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");
const DSH_E2E_REQUIRED = process.env.DSH_E2E_REQUIRED === "1";
// Requiring the harness implies enabling it, so CI can set only
// DSH_E2E_REQUIRED=1 and still fail when the host is missing.
const DSH_E2E = process.env.DSH_E2E === "1" || DSH_E2E_REQUIRED;

const PASS_PREFIX = "dsh-e2e:";
const REMINDER_MARKER = 'source="phronia"';
const CHILD_MARKER = "<!-- phronia-dsh:";
const DENY_CODE = "DISPATCH_TASK_NOT_IN_PROGRESS";
const ROLE_SKILL_HEADING = "# phronia-agent-implement";
const EVIDENCE_REL = path.join(".phronia", ".runtime", "harness", "dsh.plugin.json");

function log(message) {
  process.stdout.write(`${PASS_PREFIX} ${message}\n`);
}

function skip(reason) {
  log(`skipped (${reason})`);
  process.exit(0);
}

function fail(message) {
  process.stderr.write(`${PASS_PREFIX} FAILED: ${message}\n`);
  process.exit(1);
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: "utf8",
    timeout: options.timeoutMs ?? 180_000,
    cwd: options.cwd,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function findDsh() {
  const result = run("dsh", ["--version"], { timeoutMs: 15_000 });
  if (result.error || result.status !== 0) {
    return null;
  }
  return (result.stdout ?? "").trim() || "unknown";
}

function ensurePluginBuilt() {
  const entry = path.join(PLUGIN_ROOT, "lib", "index.js");
  if (fs.existsSync(entry)) return;
  log("lib/index.js missing; building @phronia/dsh before install");
  const result = run("pnpm", ["--filter", "@phronia/dsh", "build"], {
    cwd: path.resolve(PLUGIN_ROOT, "..", ".."),
  });
  if (result.status !== 0) {
    fail(
      `could not build @phronia/dsh (exit ${String(result.status)}):\n${
        result.stderr || result.stdout
      }`,
    );
  }
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

function writeTaskProject(root, options) {
  const taskId = options.taskId;
  const taskDir = path.join(root, ".phronia", "tasks", taskId);
  writeFile(path.join(root, ".phronia", "config.yaml"), "session_auto_commit: false\n");
  writeFile(
    path.join(root, ".phronia", "workflow.md"),
    [
      "# Workflow",
      "",
      "## Phase Index",
      "",
      "- Phase 1: Plan",
      "- Phase 2: Execute",
      "",
      "## Phase 1: Plan",
      "",
      "Plan the work.",
      "",
      "[workflow-state:in_progress]",
      "Execute the task.",
      "[/workflow-state:in_progress]",
      "",
    ].join("\n"),
  );
  writeFile(
    path.join(root, ".phronia", "spec", "guides", "index.md"),
    "# Guides\n",
  );
  writeFile(
    path.join(taskDir, "task.json"),
    `${JSON.stringify(
      {
        id: taskId,
        title: "dsh E2E task",
        status: options.status,
        dev_type: "backend",
        scope: "dsh-plugin",
        package: "dsh-plugin",
        subtasks: [],
        children: [],
        parent: null,
      },
      null,
      2,
    )}\n`,
  );
  writeFile(path.join(taskDir, "prd.md"), "# dsh E2E task\n\nScripted host session.\n");
  writeFile(
    path.join(taskDir, "implement.jsonl"),
    `${JSON.stringify({ file: ".phronia/spec/guides/index.md", reason: "e2e" })}\n`,
  );
  writeFile(path.join(taskDir, "check.jsonl"), "");
  if (options.currentTask !== null) {
    writeFile(
      path.join(root, ".phronia", ".runtime", "sessions", `${options.sessionKey}.json`),
      `${JSON.stringify({ current_task: `.phronia/tasks/${taskId}` })}\n`,
    );
  }
  // Minimal child role skill so the child can prove it loaded exactly one role.
  writeFile(
    path.join(root, ".dsh", "skills", "phronia-agent-implement", "SKILL.md"),
    [
      "---",
      "name: phronia-agent-implement",
      "description: E2E child-only implement role",
      "user-invocable: false",
      "---",
      "",
      ROLE_SKILL_HEADING,
      "",
      "You are the dsh E2E implement role. Read this skill, report this first",
      "heading line, and confirm whether you see a Phronia system reminder.",
      "Do not edit files.",
      "",
    ].join("\n"),
  );
}

function scenarioPrompt(scenario) {
  if (scenario === "main") {
    return [
      "You are running a Phronia dsh main-context check.",
      "1. Confirm the Phronia main-session context is present (look for a phronia system reminder).",
      "2. Do not dispatch any sub-agent and do not call phronia_wait.",
      "3. Report whether the Phronia reminder is present. Do not poll or sleep.",
    ].join("\n");
  }
  if (scenario === "admission") {
    return [
      "You are running a Phronia dsh dispatch-admission check.",
      "1. Call `phronia_dispatch` exactly once with role `implement`, task_ref `.phronia/tasks/blocked-task`,",
      "   and prompt `Implement the blocked task.`",
      "2. The task is planning, so the policy must deny the dispatch before a child exists.",
      "3. Do not retry or work around the denial. Report the returned state, code, and reason.",
      "4. Do not call phronia_wait. Never poll or sleep.",
    ].join("\n");
  }
  if (scenario === "dispatch-wait") {
    return [
      "You are running a Phronia dsh dispatch/wait check.",
      "1. Call `phronia_dispatch` exactly once with role `implement`, task_ref `.phronia/tasks/demo-task`,",
      "   and prompt: `Read .dsh/skills/phronia-agent-implement/SKILL.md, report its first heading line, and say whether you see a Phronia system reminder. Do not edit files.`",
      "2. Read the returned childId. Report it exactly.",
      "3. Call `phronia_wait` once with subagent_id set to that exact childId.",
      "4. Call `phronia_wait` a second time with the same subagent_id. This second call happens after the child settled; it must return the recorded state from the ledger, not a timeout.",
      "5. Report both wait results (state and source), the child heading line, and whether the child saw a Phronia reminder. Never poll or sleep.",
    ].join("\n");
  }
  return [
    "You are running a Phronia dsh unknown-child check.",
    "1. Call `phronia_wait` exactly once with subagent_id `session-does-not-exist`.",
    "2. The child is unknown; expect an immediate fail-closed state with a reason.",
    "3. Do not retry, poll, or sleep. Report the returned state and reason.",
  ].join("\n");
}

const TEXT_EXTENSIONS = new Set([
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".md",
  ".txt",
  ".log",
  ".out",
  ".html",
]);

function collectTextFiles(root, limit = 5000) {
  const files = [];
  const stack = [root];
  while (stack.length > 0 && files.length < limit) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (
        TEXT_EXTENSIONS.has(path.extname(entry.name)) ||
        entry.name.endsWith(".jsonl.zstd")
      ) {
        files.push(full);
      }
    }
  }
  return files;
}

function collectStrings(value, out) {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) collectStrings(entry, out);
  }
}

/**
 * dsh appends one zstd frame per commit, so the session log is a concatenated
 * multi-frame stream. Node's one-shot zstd API decodes only the first frame;
 * the `zstd` CLI decodes every frame. Fall back to the one-shot API when the
 * CLI is unavailable.
 */
function decompressZstd(file) {
  const cli = spawnSync("zstd", ["-dc", file], {
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!cli.error && cli.status === 0) {
    return cli.stdout.toString("utf8");
  }
  if (typeof zlib.zstdDecompressSync === "function") {
    return zlib.zstdDecompressSync(fs.readFileSync(file)).toString("utf8");
  }
  throw new Error("zstd is unavailable (install the zstd CLI or use Node >= 22.15)");
}

/** Read and decompress every text/session file under the roots. */
function collectSearchText(roots) {
  const chunks = [];
  for (const root of roots) {
    for (const file of collectTextFiles(root)) {
      let content;
      try {
        if (file.endsWith(".zstd")) {
          content = decompressZstd(file);
        } else {
          content = fs.readFileSync(file, "utf8");
        }
      } catch {
        continue;
      }
      chunks.push(content);
      // Session JSONL is escaped when embedded; also search decoded strings so
      // `"source":"ledger"` is matched even inside JSON-encoded content.
      if (file.endsWith(".jsonl") || file.endsWith(".jsonl.zstd")) {
        for (const line of content.split("\n")) {
          if (line.trim().length === 0) continue;
          try {
            const strings = [];
            collectStrings(JSON.parse(line), strings);
            chunks.push(strings.join("\n"));
          } catch {
            // A torn line is skipped; the raw content was already collected.
          }
        }
      }
    }
  }
  return chunks.join("\n");
}

function assertContains(text, needle, description) {
  if (!text.includes(needle)) {
    fail(`missing ${description} (looked for ${JSON.stringify(needle)})`);
  }
  log(`found ${description}`);
}

function assertNotContains(text, needle, description) {
  if (text.includes(needle)) {
    fail(`unexpected ${description} (found ${JSON.stringify(needle)})`);
  }
}

function readEvidence(projectRoot) {
  const file = path.join(projectRoot, EVIDENCE_REL);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function assertNoPolling() {
  for (const source of ["wait.ts", "dispatch.ts"]) {
    const content = fs.readFileSync(path.join(PLUGIN_ROOT, "src", source), "utf8");
    for (const forbidden of ["setInterval(", "setTimeout(", "job_output(", "poll("]) {
      if (content.includes(forbidden)) {
        fail(`${source} contains forbidden polling construct: ${forbidden}`);
      }
    }
  }
  log("wait.ts and dispatch.ts have no polling/sleep/job_output construct");
}

function assertEvidence(project, scenario) {
  const evidence = readEvidence(project);
  if (!evidence) {
    fail(
      `${scenario}: plugin evidence missing at ${path.join(
        project,
        EVIDENCE_REL,
      )}; the plugin never completed a context call`,
    );
  }
  const events = Array.isArray(evidence.events) ? evidence.events : [];
  if (!events.includes("agent/pre-step")) {
    fail(`${scenario}: evidence does not include agent/pre-step: ${events.join(", ")}`);
  }
  if (!events.includes("subagent/end")) {
    fail(`${scenario}: evidence does not include the settlement listener subagent/end: ${events.join(", ")}`);
  }
  if (!events.includes("tool/phronia_dispatch")) {
    fail(`${scenario}: evidence does not include the dispatch registration: ${events.join(", ")}`);
  }
  if (evidence.capabilities?.dispatch !== true) {
    fail(`${scenario}: evidence does not claim phronia_dispatch`);
  }
  if (evidence.capabilities?.wait !== true) {
    fail(`${scenario}: evidence does not claim phronia_wait`);
  }
  log(`${scenario}: evidence records dispatch + settlement listener`);
}

function runScenario({ dshHome, homeRoot, scenario }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `phronia-dsh-e2e-${scenario}-`));
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  writeTaskProject(project, {
    taskId: "blocked-task",
    status: "planning",
    currentTask: null,
    sessionKey: "dsh_demo",
  });
  writeTaskProject(project, {
    taskId: "demo-task",
    status: "in_progress",
    currentTask: null,
    sessionKey: "dsh_demo",
  });
  const promptFile = path.join(root, "prompt.txt");
  writeFile(promptFile, scenarioPrompt(scenario));

  const pluginSpec =
    process.env.DSH_E2E_PLUGIN_SPEC || `file:${PLUGIN_ROOT}`;
  const modelPatch = process.env.DSH_E2E_PATCH;
  if (modelPatch && !fs.existsSync(modelPatch)) {
    fail(`DSH_E2E_PATCH not found: ${modelPatch}`);
  }

  const install = run(
    "dsh",
    ["plugin", "--profile", "headless", "add", pluginSpec],
    { env: { HOME: homeRoot, DSH_HOME: dshHome }, cwd: project },
  );
  if (install.status !== 0) {
    fail(
      `dsh plugin install failed (exit ${String(install.status)}):\n${
        install.stderr || install.stdout
      }`,
    );
  }
  log(`${scenario}: installed profile plugin via ${pluginSpec}`);

  const sessionArgs = ["--profile", "headless"];
  if (modelPatch) {
    sessionArgs.push("--patch", modelPatch);
    log(`${scenario}: using model patch ${modelPatch}`);
  }
  sessionArgs.push(fs.readFileSync(promptFile, "utf8"));

  const session = run(
    "dsh",
    sessionArgs,
    { env: { HOME: homeRoot, DSH_HOME: dshHome }, cwd: project, timeoutMs: 300_000 },
  );
  if (session.status !== 0) {
    fail(
      `${scenario}: headless session failed (exit ${String(session.status)}):\n${
        session.stderr || session.stdout
      }`,
    );
  }
  if (process.env.DSH_E2E_DEBUG === "1") {
    if (session.stdout) process.stdout.write(session.stdout);
    if (session.stderr) process.stderr.write(session.stderr);
  }
  log(`${scenario}: headless session completed`);

  assertEvidence(project, scenario);

  // Search this scenario's decompressed sessions (plus host output), never the
  // project fixture files. A role skill on disk must not satisfy a claim that
  // the child read it.
  const sessionRoot = path.join(dshHome, "sessions");
  const encodedProject = project.replace(/[/\\:]/g, "-");
  let sessionDirs = [];
  try {
    sessionDirs = fs
      .readdirSync(sessionRoot)
      .filter((name) => name.includes(encodedProject))
      .map((name) => path.join(sessionRoot, name));
  } catch {
    sessionDirs = [];
  }
  const text = [
    collectSearchText(sessionDirs),
    session.stdout ?? "",
    session.stderr ?? "",
  ].join("\n");
  assertContains(text, REMINDER_MARKER, `${scenario}: main context reminder`);

  if (scenario === "main") {
    return project;
  }

  if (scenario === "admission") {
    assertContains(text, DENY_CODE, "planning-task denial code");
    assertContains(text, '"state":"denied"', "denied dispatch result");
    assertNotContains(text, '"state":"started"', "started child in a denied dispatch");
    return project;
  }

  if (scenario === "dispatch-wait") {
    assertContains(text, '"state":"started"', "dispatch handle result");
    const childMatch = /"childId"\s*:\s*"([^"]+)"/.exec(text);
    if (!childMatch) {
      fail("dispatch result did not expose a childId");
    }
    log(`dispatch returned childId ${childMatch[1]}`);
    assertContains(text, CHILD_MARKER, "child first-step context marker");
    assertContains(text, ROLE_SKILL_HEADING, "child role-skill heading");
    assertContains(text, '"source":"ledger"', "late wait served from the ledger");
    assertContains(text, '"state":"completed"', "completed settlement");
    assertNotContains(text, "wait aborted", "wait timeout/abort result");
    return project;
  }

  assertContains(text, '"state":"unknown"', "unknown-child fail-closed result");
  assertContains(text, "no subagent with id", "unknown-child reason");
  return project;
}

function main() {
  if (!DSH_E2E) {
    skip("set DSH_E2E=1 to run the real-host harness");
  }
  const version = findDsh();
  if (!version) {
    if (DSH_E2E_REQUIRED) {
      fail(
        "dsh was not found on PATH and DSH_E2E_REQUIRED=1; install a supported dsh (0.1.x, 0.2.x, or 0.4.0-rc.2+ <0.5.0) or unset DSH_E2E_REQUIRED",
      );
    }
    skip("dsh binary is not installed on PATH; no real host to exercise");
  }
  log(`using dsh ${version}`);

  ensurePluginBuilt();

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "phronia-dsh-e2e-"));
  const homeRoot = path.join(work, "home");
  const dshHome = path.join(homeRoot, ".dsh");
  fs.mkdirSync(dshHome, { recursive: true });

  try {
    assertNoPolling();
    for (const scenario of ["main", "admission", "dispatch-wait", "unknown"]) {
      runScenario({ dshHome, homeRoot, scenario });
    }
    log("all real-host assertions passed");
  } finally {
    if (process.env.DSH_E2E_KEEP === "1") {
      log(`keeping work dir: ${work}`);
    } else {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}

main();
