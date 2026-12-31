import { describe, expect, it, vi } from "vitest";
import {
  SessionProjectGate,
  cwdOf,
  liveCwdOf,
  sessionIdOf,
} from "../src/session-gate.js";

function gateFor(
  resolve: (cwd: string) => string | null,
  maxSessions?: number,
): SessionProjectGate {
  return new SessionProjectGate({
    projectMarkers: [".phronia"],
    findRoot: (cwd) => resolve(cwd),
    ...(maxSessions === undefined ? {} : { maxSessions }),
  });
}

describe("session project gate", () => {
  it("observes a project root and reuses it", () => {
    const findRoot = vi.fn(() => "/project");
    const gate = gateFor(findRoot);
    expect(gate.observe("s1", "/project/sub")).toBe("/project");
    expect(gate.rootFor("s1")).toBe("/project");
    expect(gate.isPhroniaSession("s1")).toBe(true);
    expect(findRoot).toHaveBeenCalledTimes(1);
  });

  it("distinguishes an observed non-project from an unobserved session", () => {
    const gate = gateFor((cwd) => (cwd === "/project" ? "/project" : null));
    expect(gate.rootFor("s1")).toBeUndefined();
    expect(gate.observe("s1", "/tmp")).toBeNull();
    expect(gate.rootFor("s1")).toBeNull();
    expect(gate.isPhroniaSession("s1", "/project")).toBe(false);
  });

  it("uses the fallback cwd only when the session was never observed", () => {
    const findRoot = vi.fn((cwd: string) =>
      cwd.startsWith("/project") ? "/project" : null,
    );
    const gate = gateFor(findRoot);
    expect(gate.isPhroniaSession("s1", "/project/sub")).toBe(true);
    expect(findRoot).toHaveBeenCalledTimes(1);

    expect(gate.isPhroniaSession("s2")).toBe(false);
    expect(findRoot).toHaveBeenCalledTimes(1);
  });

  it("fails closed when no observation or fallback cwd exists", () => {
    const gate = gateFor(() => "/project");
    expect(gate.isPhroniaSession("unknown")).toBe(false);
    expect(gate.isPhroniaSession("unknown", null)).toBe(false);
    expect(gate.isPhroniaSession("unknown", "")).toBe(false);
  });

  it("evicts the oldest observation past its bound", () => {
    const gate = gateFor(() => "/project", 2);
    gate.observe("a", "/project/a");
    gate.observe("b", "/project/b");
    gate.observe("c", "/project/c");
    expect(gate.size).toBe(2);
    expect(gate.rootFor("a")).toBeUndefined();
    expect(gate.rootFor("b")).toBe("/project");
    expect(gate.rootFor("c")).toBe("/project");
  });

  it("refreshes recency when an existing session is observed again", () => {
    const gate = gateFor(() => "/project", 2);
    gate.observe("a", "/project/a");
    gate.observe("b", "/project/b");
    gate.observe("a", "/project/a2");
    gate.observe("c", "/project/c");
    expect(gate.rootFor("a")).toBe("/project");
    expect(gate.rootFor("b")).toBeUndefined();
  });

  it("clears every observation", () => {
    const gate = gateFor(() => "/project");
    gate.observe("a", "/project");
    gate.clear();
    expect(gate.size).toBe(0);
    expect(gate.rootFor("a")).toBeUndefined();
  });
});

describe("session extraction helpers", () => {
  it("reads the session id from the shapes dsh exposes", () => {
    expect(
      sessionIdOf({ agent: { session: { header: { id: "one" } } } }),
    ).toBe("one");
    expect(sessionIdOf({ agent: { session: { id: "two" } } })).toBe("two");
    expect(sessionIdOf({ session: { header: { id: "three" } } })).toBe(
      "three",
    );
    expect(sessionIdOf({ session_id: "four" })).toBe("four");
    expect(sessionIdOf({})).toBeNull();
    expect(sessionIdOf(null)).toBeNull();
  });

  it("reads the session cwd without falling back to the process cwd", () => {
    expect(
      cwdOf({ agent: { session: { header: { cwd: "/project" } } } }),
    ).toBe("/project");
    expect(cwdOf({ agent: { cwd: "/agent" } })).toBe("/agent");
    expect(cwdOf({ session: { cwd: "/session" } })).toBe("/session");
    expect(cwdOf({})).toBeNull();
  });

  it("prefers the live workingDirectory service over session header metadata", () => {
    const session = { header: { id: "s1", cwd: "/original" } };
    const execution = { agent: { session } };
    const getWorkingDirectory = vi.fn((candidate: unknown) =>
      candidate === session ? "/moved/live" : null,
    );
    const host = {
      get: (name: string) =>
        name === "workingDirectory" ? { get: getWorkingDirectory } : undefined,
    };
    expect(liveCwdOf(host, execution)).toBe("/moved/live");
    expect(getWorkingDirectory).toHaveBeenCalledWith(session);
  });

  it("falls back to legacy cwd metadata when the live service is absent or fails", () => {
    const execution = {
      agent: { session: { header: { cwd: "/original" } } },
    };
    expect(liveCwdOf(undefined, execution)).toBe("/original");
    expect(
      liveCwdOf(
        {
          get: () => ({
            get: () => {
              throw new Error("disposed");
            },
          }),
        },
        execution,
      ),
    ).toBe("/original");
    expect(liveCwdOf({ get: () => ({}) }, execution)).toBe("/original");
  });
});
