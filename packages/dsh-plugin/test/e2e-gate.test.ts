import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RUNNER = path.resolve(
  fileURLToPath(new URL("../e2e/run.mjs", import.meta.url)),
);

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.DSH_E2E;
  delete env.DSH_E2E_REQUIRED;
  return env;
}

function runE2E(overrides: NodeJS.ProcessEnv): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [RUNNER], {
    encoding: "utf8",
    // An empty PATH guarantees `dsh` is not found regardless of the machine,
    // so this test never launches a real host from the default suite.
    env: { ...baseEnv(), PATH: "", ...overrides },
    timeout: 30_000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("dsh E2E gating", () => {
  it("skips with a reason when DSH_E2E is not set", () => {
    const result = runE2E({});
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("skipped");
    expect(result.stdout).toContain("DSH_E2E=1");
  });

  it("skips when DSH_E2E=1 but no dsh is on PATH", () => {
    const result = runE2E({ DSH_E2E: "1" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("skipped");
    expect(result.stdout).toContain("dsh binary is not installed");
  });

  it("fails when DSH_E2E_REQUIRED=1 and dsh is absent", () => {
    const result = runE2E({ DSH_E2E: "1", DSH_E2E_REQUIRED: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dsh was not found");
    expect(result.stderr).toContain("DSH_E2E_REQUIRED=1");
  });

  it("treats DSH_E2E_REQUIRED=1 alone as an enabled, required run", () => {
    const result = runE2E({ DSH_E2E_REQUIRED: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dsh was not found");
  });
});
