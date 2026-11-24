/**
 * The agent names a feedback submission carries: names only, deduplicated and
 * capped, absent when there are none; and a Worker older than the field (it
 * refuses unknown fields by name) still gets the feedback, without them. The
 * network is a fake `fetch`; nothing leaves the process.
 */
import { describe, expect, test } from "bun:test";
import {
  FEEDBACK_AGENTS_MAX,
  FEEDBACK_DISABLED_MESSAGE,
  feedbackAgentNames,
  PRODUCT_FEEDBACK_URL,
  productFeedbackPayload,
  sendProductFeedback,
  type ProductFeedbackPayload,
} from "./product-feedback";

const META = { version: "0.28.40", os: "macOS", surface: "inbox" as const };

describe("feedbackAgentNames", () => {
  test("keeps short names only: no paths (absolute, relative or ~), commas, markup, non-strings or long text", () => {
    expect(
      feedbackAgentNames([
        "Claude Code",
        "/Users/ada/work/secret",
        "Users/ada/secret",
        "x/../../etc",
        "src/app",
        "~/.codex",
        "notes.md",
        "a, b",
        "<b>Pi</b>",
        42,
        null,
        { name: "Pi" },
        "",
        "   ",
        "The search box forgets my last query, every single time",
        "Codex",
        "Windsurf / Devin",
      ]),
    ).toEqual(["Claude Code", "Codex", "Windsurf / Devin"]);
  });

  test("deduplicates (case and spacing aside), keeping the first and its order", () => {
    expect(feedbackAgentNames(["Codex", "Claude Code", "codex", "  Claude   Code ", "CODEX", "Pi"])).toEqual(["Codex", "Claude Code", "Pi"]);
  });

  test(`caps the list at ${FEEDBACK_AGENTS_MAX}`, () => {
    const many = Array.from({ length: 20 }, (_, i) => `Agent ${i}`);
    expect(feedbackAgentNames(many)).toEqual(many.slice(0, FEEDBACK_AGENTS_MAX));
  });
});

describe("productFeedbackPayload", () => {
  test("carries the cleaned names, and no agents key at all when there are none", () => {
    const withAgents = productFeedbackPayload({ message: "hi" }, { ...META, agents: ["Codex", "codex", "/tmp/x"] });
    expect(withAgents.agents).toEqual(["Codex"]);
    for (const agents of [undefined, [], ["", "/nope"]]) {
      const payload = productFeedbackPayload({ message: "hi" }, { ...META, agents });
      expect(Object.keys(payload).sort()).toEqual(["message", "os", "surface", "version"]);
    }
  });
});

describe("sendProductFeedback disabled in asis", () => {
  const payload: ProductFeedbackPayload = {
    message: "The search box forgets my last query.",
    version: "0.28.40",
    os: "macOS",
    surface: "inbox",
    agents: ["Claude Code", "Codex"],
  };

  test("PRODUCT_FEEDBACK_URL is empty and sendProductFeedback refuses without making HTTP requests", async () => {
    expect(PRODUCT_FEEDBACK_URL).toBe("");
    let called = 0;
    const fake = (async () => {
      called += 1;
      return Response.json({ ok: true }, { status: 201 });
    }) as unknown as typeof fetch;

    const result = await sendProductFeedback(payload, { url: "http://127.0.0.1:9/feedback", fetch: fake });
    expect(called).toBe(0);
    expect(result).toEqual({ ok: false, reason: FEEDBACK_DISABLED_MESSAGE, unavailable: false });
  });
});
