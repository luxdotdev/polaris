import { describe, expect, test } from "bun:test";
import { sendRoute } from "./sendRoute.ts";

describe("where the session composer sends a draft", () => {
  test("/btw goes to the Aside on ↵ (a steer while Working) and on ⌘↵ (a queued follow-up)", () => {
    const draft = { elsewhere: false, shell: false, aside: "why the retry?" };

    expect([sendRoute(draft, "enter"), sendRoute(draft, "queue")]).toEqual([
      { kind: "aside", question: "why the retry?" },
      { kind: "aside", question: "why the retry?" },
    ]);
  });

  test("/btw while a Lead's Task owns the composer is refused, never sent to the worker", () => {
    const draft = { elsewhere: true, shell: false, aside: "why the retry?" };

    expect([sendRoute(draft, "enter"), sendRoute(draft, "queue")]).toEqual([
      { kind: "aside-elsewhere" },
      { kind: "aside-elsewhere" },
    ]);
  });

  test("any other draft is a Turn, shell mode runs its command, and another owner takes ↵", () => {
    expect(sendRoute({ elsewhere: false, shell: false, aside: null }, "queue")).toEqual({
      kind: "turn",
    });
    expect(sendRoute({ elsewhere: false, shell: true, aside: null }, "enter")).toEqual({
      kind: "shell",
    });
    expect(sendRoute({ elsewhere: true, shell: false, aside: null }, "enter")).toEqual({
      kind: "elsewhere",
    });
  });
});
