import { describe, expect, it } from "vitest";
import {
  applyPhroniaMessage,
  digestContextResponse,
  isPhroniaMessage,
  latestUserText,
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

describe("message insertion", () => {
  it("prepends on the first step and keeps one breadcrumb", () => {
    const payload = {
      messages: [{ role: "user", content: "first" }],
    };
    applyPhroniaMessage(payload, "<system-reminder>one</system-reminder>", {
      first: true,
    });
    expect(payload.messages).toHaveLength(2);
    expect(payload.messages[0]).toEqual({
      role: "user",
      content: "<system-reminder>one</system-reminder>",
    });
  });

  it("strips a prior breadcrumb and appends on later steps", () => {
    const payload = {
      messages: [
        { role: "user", content: '<system-reminder source="phronia">old</system-reminder>' },
        { role: "user", content: "work" },
      ],
    };
    applyPhroniaMessage(payload, "<system-reminder>new</system-reminder>", {
      first: false,
    });
    expect(payload.messages).toHaveLength(2);
    expect(payload.messages[1]).toEqual({
      role: "user",
      content: "<system-reminder>new</system-reminder>",
    });
  });

  it("uses the inbox prepend/replace API when available", () => {
    const prepended: unknown[] = [];
    const replaced: unknown[] = [];
    const first = {
      messages: [],
      inbox: {
        prepend: (message: unknown) => prepended.push(message),
      },
    };
    applyPhroniaMessage(first, "<system-reminder>one</system-reminder>", {
      first: true,
    });
    expect(prepended).toHaveLength(1);
    expect(first.messages).toHaveLength(0);

    const later = {
      messages: [],
      inbox: {
        replace: (match: (message: unknown) => boolean, message: unknown) => {
          expect(match).toBe(isPhroniaMessage);
          replaced.push(message);
        },
      },
    };
    applyPhroniaMessage(later, "<system-reminder>two</system-reminder>", {
      first: false,
    });
    expect(replaced).toHaveLength(1);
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
