import { describe, expect, it, vi } from "vitest";
import {
  DSH_CONTEXT_ENV,
  extractSessionId,
  registerSessionEnv,
  resolveContextId,
} from "../src/session-env.js";
import { SessionProjectGate, liveCwdOf } from "../src/session-gate.js";

function gate(root: string | null): SessionProjectGate {
  return new SessionProjectGate({
    projectMarkers: [".phronia"],
    findRoot: () => root,
  });
}

describe("shell identity", () => {
  it("sanitizes a native session id", () => {
    expect(resolveContextId("abc-123")).toBe("dsh_abc-123");
    expect(resolveContextId(" a b/c ")).toBe("dsh_a_b_c");
  });

  it("hashes ids that would produce an unsafe or oversized key", () => {
    const long = resolveContextId("x".repeat(200));
    expect(long).toMatch(/^dsh_[0-9a-f]{24}$/);
    const punctuation = resolveContextId("!!!");
    expect(punctuation).toMatch(/^dsh_[0-9a-f]{24}$/);
  });

  it("returns null for empty or absent ids", () => {
    expect(resolveContextId("")).toBeNull();
    expect(resolveContextId("   ")).toBeNull();
    expect(resolveContextId(null)).toBeNull();
    expect(resolveContextId(undefined)).toBeNull();
  });

  it("extracts the session id from common execution shapes", () => {
    expect(
      extractSessionId({ agent: { session: { header: { id: "one" } } } }),
    ).toBe("one");
    expect(extractSessionId({ agent: { session: { id: "two" } } })).toBe("two");
    expect(extractSessionId({ session: { header: { id: "three" } } })).toBe(
      "three",
    );
    expect(extractSessionId({})).toBeNull();
  });

  it("registers the managed variable and resolves per execution", () => {
    const register = vi.fn(() => vi.fn());
    const ctx = { shellEnv: { register } };
    const dispose = registerSessionEnv(ctx, { gate: gate("/project") });
    expect(typeof dispose).toBe("function");
    expect(register).toHaveBeenCalledTimes(1);
    const spec = register.mock.calls[0][0] as {
      name: string;
      variables: Record<string, unknown>;
      resolve: (execution: unknown) => Record<string, string>;
    };
    expect(spec.name).toBe("phronia-dsh-session");
    expect(spec.variables).toHaveProperty(DSH_CONTEXT_ENV);
    expect(
      spec.resolve({
        agent: { session: { header: { id: "abc", cwd: "/project" } } },
      }),
    ).toEqual({ [DSH_CONTEXT_ENV]: "dsh_abc" });
    expect(spec.resolve({})).toEqual({});
  });

  it("stays inert for sessions outside a .phronia project", () => {
    const register = vi.fn(() => vi.fn());
    const ctx = { shellEnv: { register } };
    registerSessionEnv(ctx, { gate: gate(null) });
    const spec = register.mock.calls[0][0] as {
      resolve: (execution: unknown) => Record<string, string>;
    };
    expect(
      spec.resolve({ agent: { session: { header: { id: "abc" } } } }),
    ).toEqual({});
  });

  it("uses the session header cwd only when the gate has not observed it", () => {
    const findRoot = vi.fn(() => "/project");
    const gate = new SessionProjectGate({
      projectMarkers: [".phronia"],
      findRoot,
    });
    const register = vi.fn(() => vi.fn());
    registerSessionEnv({ shellEnv: { register } }, { gate });
    const spec = register.mock.calls[0][0] as {
      resolve: (execution: unknown) => Record<string, string>;
    };
    expect(
      spec.resolve({
        agent: { session: { header: { id: "abc", cwd: "/project" } } },
      }),
    ).toEqual({ [DSH_CONTEXT_ENV]: "dsh_abc" });
    // A second call without cwd uses the cached observation, not a new probe.
    expect(
      spec.resolve({ agent: { session: { header: { id: "abc" } } } }),
    ).toEqual({ [DSH_CONTEXT_ENV]: "dsh_abc" });
    expect(findRoot).toHaveBeenCalledTimes(1);
  });

  it("uses the 0.4 live working directory instead of a stale header cwd", () => {
    const findRoot = vi.fn((cwd: string) =>
      cwd === "/project/live" ? "/project" : null,
    );
    const gate = new SessionProjectGate({
      projectMarkers: [".phronia"],
      findRoot,
    });
    const register = vi.fn(() => vi.fn());
    const ctx = {
      shellEnv: { register },
      get: (name: string) =>
        name === "workingDirectory" ? { get: () => "/project/live" } : undefined,
    };
    registerSessionEnv(ctx, {
      gate,
      resolveCwd: (execution) => liveCwdOf(ctx, execution),
    });
    const spec = register.mock.calls[0][0] as {
      resolve: (execution: unknown) => Record<string, string>;
    };
    expect(
      spec.resolve({
        agent: { session: { header: { id: "abc", cwd: "/outside" } } },
      }),
    ).toEqual({ [DSH_CONTEXT_ENV]: "dsh_abc" });
    expect(findRoot).toHaveBeenCalledWith("/project/live", [".phronia"]);
  });

  it("does nothing when shellEnv is absent", () => {
    expect(
      registerSessionEnv({}, { gate: gate("/project") }),
    ).toBeUndefined();
  });

  it("registers nothing without a gate instead of leaking the key", () => {
    const register = vi.fn(() => vi.fn());
    expect(registerSessionEnv({ shellEnv: { register } })).toBeUndefined();
    expect(register).not.toHaveBeenCalled();
  });
});
