import { SessionState } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { answerIn, answerOf, askedAnswerOf, MISSING_ANSWER } from "./answer.ts";

const reply = (answer: string | null) =>
  `Looked again.\n\n\`\`\`json\n${JSON.stringify({ findings: [], revised: [], withdrawn: [], answer })}\n\`\`\``;

describe("the Reviewer's answer", () => {
  test("is the last reply document's answer", () => {
    const twice = `${reply("Let me check.")}\n\n${reply("Yes: line 41 still multiplies.")}`;

    expect(answerIn(twice)).toBe("Yes: line 41 still multiplies.");
    expect(
      answerOf({ status: "completed", messages: [reply("Let me check."), reply("Yes.")] })
    ).toEqual({ kind: "answered", text: "Yes." });
    expect(answerIn("no document here")).toBeNull();
    expect(answerIn("```json\nnot json\n```")).toBeNull();
  });

  test("is found after an answer that quotes code", () => {
    const quoted = `Line 42 is:\n\n\`\`\`ts\nx();\n\`\`\`\n\n${reply("It's a constant.")}`;

    expect(answerOf({ status: "completed", messages: [quoted] })).toEqual({
      kind: "answered",
      text: "It's a constant.",
    });
  });

  test("waits while the Turn works", () => {
    expect(answerOf(null)).toEqual({ kind: "thinking" });
    expect(answerOf({ status: "working", messages: [reply("early")] })).toEqual({
      kind: "thinking",
    });
  });

  test("falls back to prose, then to a plain statement", () => {
    expect(answerOf({ status: "completed", messages: [reply("It's fine.")] })).toEqual({
      kind: "answered",
      text: "It's fine.",
    });
    expect(answerOf({ status: "completed", messages: [reply(null)] })).toEqual({
      kind: "answered",
      text: "Looked again.",
    });
    expect(answerOf({ status: "completed", messages: [] })).toEqual({
      kind: "answered",
      text: "No answer; the review is unchanged.",
    });
    expect(answerOf({ status: "failed", messages: [] }).kind).toBe("failed");
  });
});

test("an ask's answer reads as missing only once a caught-up session is at rest without it", () => {
  forEveryCombination(
    {
      found: [false, true],
      synchronized: [false, true],
      state: [null, ...SessionState.literals],
    },
    ({ found, synchronized, state }) => {
      const turn = found ? { status: "working" as const, messages: [] } : null;
      const answer = askedAnswerOf({ turn, synchronized, state });
      const missing = answer.kind === "failed" && answer.text === MISSING_ANSWER;

      if (found || !synchronized || state === null) expect(missing).toBe(false);

      // Mid-Turn, starting, or paused on the user: the asked Turn may still arrive.
      if (state === "working" || state === "starting" || state === "needs-you") {
        expect(missing).toBe(false);
      }

      if (state === "idle" || state === "archived") expect(missing).toBe(!found && synchronized);
    }
  );
});
