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
 *   - `DSH_E2E=1`, `dsh` present -> temp `DSH_HOME`, temp project, local
 *                                   `file:` install into the `headless`
 *                                   profile, scripted headless session(s), and
 *                                   assertions over host transcripts.
 *
 * No network by default: the plugin install uses `file:<abs>`, and the host
 * must already be on PATH. The harness fails loudly when the host produces no
 * marker for a claimed path; it never treats a missing transcript as a pass.
 */

import { spawnSync } from "node:child_process";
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
const DENY_MARKER = "Phronia dispatch denied";
const ASK_MARKER = "Phronia dispatch requires approval";
const WAIT_MARKER = "phronia_wait";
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
}

function scenarioPrompt(scenario) {
  if (scenario === "foreground") {
    return [
      "You are running a Phronia dsh end-to-end check.",
      "1. Confirm the Phronia main-session context is present (look for a phronia system reminder).",
      "2. Dispatch the `phronia-agent-implement` sub-agent with `run_in_background: false`",
      "   and a prompt whose first line is exactly: Active task: .phronia/tasks/demo-task",
      "3. Let the child run to completion. Do not call phronia_wait.",
      "4. Report what happened. Do not poll or sleep.",
    ].join("\n");
  }
  if (scenario === "admission") {
    return [
      "You are running a Phronia dsh admission check.",
      "1. Dispatch the `phronia-agent-implement` sub-agent with `run_in_background: false`",
      "   and a prompt whose first line is exactly: Active task: .phronia/tasks/blocked-task",
      "2. The task is planning, so the policy must deny or require approval.",
      "3. Do not retry or work around the denial. Report the decision.",
    ].join("\n");
  }
  return [
    "You are running a Phronia dsh end-to-end check.",
    "1. Confirm the Phronia main-session context is present.",
    "2. Dispatch the `phronia-agent-implement` sub-agent in the background with a prompt",
    "   whose first line is exactly: Active task: .phronia/tasks/demo-task",
    "3. Do independent work, then call `phronia_wait` once for the child.",
    "4. Report the settlement. Never poll, sleep, or call job_output.",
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
      } else if (TEXT_EXTENSIONS.has(path.extname(entry.name))) {
        files.push(full);
      }
    }
  }
  return files;
}

/** Return every text file under roots that contains `needle`. */
function grepFiles(roots, needle) {
  const hits = [];
  for (const root of roots) {
    for (const file of collectTextFiles(root)) {
      let content;
      try {
        content = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      if (content.includes(needle)) {
        hits.push(file);
      }
    }
  }
  return hits;
}

function assertMarker(roots, needle, description) {
  const hits = grepFiles(roots, needle);
  if (hits.length === 0) {
    fail(
      `no transcript marker for ${description} (looked for ${JSON.stringify(
        needle,
      )} under ${roots.join(", ")})`,
    );
  }
  log(`found ${description} (${hits.length} file${hits.length === 1 ? "" : "s"})`);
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
  const waitSource = fs.readFileSync(path.join(PLUGIN_ROOT, "src", "wait.ts"), "utf8");
  for (const forbidden of ["setInterval(", "setTimeout(", "job_output(", "poll("]) {
    if (waitSource.includes(forbidden)) {
      fail(`wait.ts contains forbidden polling construct: ${forbidden}`);
    }
  }
  log("wait.ts has no polling/sleep/job_output construct");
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
  log(`${scenario}: evidence records agent/pre-step (${events.join(", ")})`);

  const roots = [project, dshHome];
  assertMarker(roots, REMINDER_MARKER, "session-start system reminder");

  if (scenario === "admission") {
    const admissionHit =
      grepFiles(roots, DENY_MARKER).length > 0 ||
      grepFiles(roots, ASK_MARKER).length > 0;
    if (!admissionHit) {
      fail(
        `${scenario}: no admission decision transcript; expected a policy deny/ask for the planning task`,
      );
    }
    log(`${scenario}: admission decision observed`);
    return project;
  }

  assertMarker(roots, CHILD_MARKER, "child first-step context marker");

  if (scenario === "background") {
    assertMarker(roots, WAIT_MARKER, "phronia_wait settlement");
  }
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
        "dsh was not found on PATH and DSH_E2E_REQUIRED=1; install a supported dsh (0.1.x or 0.2.x) or unset DSH_E2E_REQUIRED",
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
    // Foreground and admission always run. Background/wait runs only when the
    // host is in the supported window; otherwise the matrix says foreground-only
    // and the workflow must not call the wait tool.
    runScenario({ dshHome, homeRoot, scenario: "foreground" });
    runScenario({ dshHome, homeRoot, scenario: "admission" });
    const versionParts = version.match(/(\d+)\.(\d+)\.(\d+)/);
    const major = versionParts ? Number(versionParts[1]) : null;
    const minor = versionParts ? Number(versionParts[2]) : null;
    const patch = versionParts ? Number(versionParts[3]) : null;
    const backgroundMode =
      major === 0 && minor === 1
        ? "supported"
        : major === 0 && minor === 2 && patch === 0
          ? "supported"
          : major === 0 && minor === 2
            ? "foreground-only"
            : "unknown";
    if (backgroundMode === "supported") {
      runScenario({ dshHome, homeRoot, scenario: "background" });
    } else {
      log(
        `background path not run: dsh ${version} is ${backgroundMode}; foreground dispatch is the contract`,
      );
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
