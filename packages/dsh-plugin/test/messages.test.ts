import { describe, expect, it } from "vitest";
import {
  digestContextResponse,
  injectPhroniaDecision,
  isPhroniaMessage,
  latestUserText,
  phroniaMessage,
  promptHasSkipKeyword,
  renderContextResponse,
  stripPhroniaMessages,
  type DshContextResponse,
} from "../src/messages.js";

function response(text: string, task = ".phronia/tasks/one"): DshContextResponse {
  return {
    schemaVersion: 1,
    blocks: [{ id: "breadcrumb", text, priority: 0 }],
    session: { key: "dsh_s", task },
    degraded: false,
  };
}

describe("context rendering", () => {
  it("renders a digest-stamped system reminder", () => {
    const rendered = renderContextResponse(response("hello"), 1024);
    expect(rendered.digest).toHaveLength(16);
    expect(rendered.rendered).toContain(
      `<system-reminder source="phronia" digest="${rendered.digest}">`,
    );
    expect(rendered.rendered).toContain(`<!-- phronia-dsh:${rendered.digest} -->`);
    expect(rendered.rendered).toContain("hello");
    expect(rendered.rendered.endsWith("</system-reminder>")).toBe(true);
  });

  it("changes the digest when block text or task changes", () => {
    expect(digestContextResponse(response("a"))).not.toBe(
      digestContextResponse(response("b")),
    );
    expect(digestContextResponse(response("a", "task-a"))).not.toBe(
      digestContextResponse(response("a", "task-b")),
    );
    expect(digestContextResponse(response("a"))).toBe(
      digestContextResponse(response("a")),
    );
  });

  it("renders and digests a downgraded prompt mutation", () => {
    const plan: DshContextResponse = {
      schemaVersion: 1,
      blocks: [],
      mutations: [{ op: "set-prompt", value: "wrapped prompt" }],
      session: { key: "dsh_s", task: ".phronia/tasks/one" },
    };
    const rendered = renderContextResponse(plan, 1024);
    expect(rendered.rendered).toContain("wrapped prompt");
    expect(digestContextResponse(plan)).not.toBe(
      digestContextResponse({
        ...plan,
        mutations: [{ op: "set-prompt", value: "different" }],
      }),
    );
  });

  it("truncates to the byte budget and marks it", () => {
    const rendered = renderContextResponse(response("x".repeat(200)), 64);
    expect(Buffer.byteLength(rendered.text, "utf8")).toBeLessThanOrEqual(64);
    expect(rendered.text).toContain("context truncated");
  });

  it("returns an empty rendering when there are no blocks", () => {
    const rendered = renderContextResponse(
      { schemaVersion: 1, blocks: [], session: null },
      1024,
    );
    expect(rendered).toMatchObject({ text: "", marker: "", rendered: "" });
  });

  it("neutralizes a closing wrapper tag inside block text", () => {
    const rendered = renderContextResponse(
      response("before </system-reminder> after"),
      1024,
    );
    expect(rendered.rendered).not.toContain("before </system-reminder> after");
    expect(rendered.rendered).toContain("&lt;/system-reminder&gt;");
  });
});

describe("message construction and decision injection", () => {
  it("builds an identified user message with a phronia source", () => {
    const message = phroniaMessage("<system-reminder>one</system-reminder>");
    expect(message.id).toEqual(expect.any(String));
    expect(message.id.length).toBeGreaterThan(0);
    expect(message.role).toBe("user");
    expect(message.content).toEqual([
      { type: "text", text: "<system-reminder>one</system-reminder>" },
    ]);
    expect(message.source).toEqual({ kind: "phronia" });
    expect(phroniaMessage("other").id).not.toBe(message.id);
  });

  it("prepends on the first step without mutating the input decision", () => {
    const originalMessages = [
      { id: "u1", role: "user", content: "first", source: { kind: "user" } },
    ];
    const decision = { kind: "enter", messages: originalMessages };
    const injected = injectPhroniaDecision(
      decision,
      "<system-reminder>one</system-reminder>",
      { first: true },
    ) as { kind: string; messages: Record<string, unknown>[] };
    expect(injected).not.toBe(decision);
    expect(injected.kind).toBe("enter");
    expect(injected.messages).toHaveLength(2);
    expect(decision.messages).toBe(originalMessages);
    expect(originalMessages).toHaveLength(1);
    expect(injected.messages[0]).toMatchObject({
      role: "user",
      source: { kind: "phronia" },
    });
    expect(injected.messages[0].id).toEqual(expect.any(String));
    expect(JSON.stringify(injected.messages[0].content)).toContain("one");
    expect(injected.messages[1]).toBe(originalMessages[0]);
  });

  it("strips a prior breadcrumb and appends on later steps", () => {
    const prior = {
      id: "p1",
      role: "user",
      content: '<system-reminder source="phronia">old</system-reminder>',
      source: { kind: "phronia" },
    };
    const real = {
      id: "u1",
      role: "user",
      content: "work",
      source: { kind: "user" },
    };
    const originalMessages = [prior, real];
    const decision = { kind: "enter", messages: originalMessages };
    const injected = injectPhroniaDecision(
      decision,
      "<system-reminder>new</system-reminder>",
      { first: false },
    ) as { messages: Record<string, unknown>[] };
    expect(injected.messages).toHaveLength(2);
    expect(injected.messages[0]).toBe(real);
    expect(injected.messages[1]).toMatchObject({
      role: "user",
      source: { kind: "phronia" },
    });
    expect(JSON.stringify(injected.messages[1].content)).toContain("new");
    expect(decision.messages).toBe(originalMessages);
    expect(originalMessages).toHaveLength(2);
  });

  it("leaves non-enter, malformed, and empty renderings untouched", () => {
    const reject = { kind: "reject", reason: "no" };
    expect(injectPhroniaDecision(reject, "context", { first: true })).toBe(
      reject,
    );
    expect(injectPhroniaDecision(undefined, "context", { first: true })).toBeUndefined();
    const malformed = { kind: "enter" };
    expect(injectPhroniaDecision(malformed, "context", { first: true })).toBe(
      malformed,
    );
    const empty = { kind: "enter", messages: [] };
    expect(injectPhroniaDecision(empty, "", { first: true })).toBe(empty);
  });

  it("detects and strips phronia messages from string and array content", () => {
    const messages = [
      { role: "user", content: '<system-reminder source="phronia">old</system-reminder>' },
      {
        role: "user",
        content: [{ type: "text", text: "<!-- phronia-dsh:abc -->" }],
      },
      { role: "user", content: "real" },
    ];
    expect(isPhroniaMessage(messages[0])).toBe(true);
    expect(isPhroniaMessage(messages[1])).toBe(true);
    expect(stripPhroniaMessages(messages)).toEqual([messages[2]]);
  });
});

describe("prompt helpers", () => {
  it("reads the latest user text from string or text parts", () => {
    expect(
      latestUserText([
        { role: "user", content: "one" },
        { role: "assistant", content: "reply" },
        { role: "user", content: [{ type: "text", text: "two" }] },
      ]),
    ).toBe("two");
    expect(latestUserText([{ role: "assistant", content: "only" }])).toBeNull();
  });

  it("matches the skip keyword with word boundaries", () => {
    expect(promptHasSkipKeyword("please no-phronia now", "no-phronia")).toBe(true);
    expect(promptHasSkipKeyword("please NO-PHRONIA now", "no-phronia")).toBe(true);
    expect(promptHasSkipKeyword("no-phroniafoo", "no-phronia")).toBe(false);
    expect(promptHasSkipKeyword("path/no-phronia.md", "no-phronia")).toBe(true);
    expect(promptHasSkipKeyword("anything", "")).toBe(false);
  });
});
