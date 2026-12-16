import { afterEach, describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { answerKeyOf, answers, answerViewOf, isLive, sendAnswer, showsFailure } from "./answer.ts";

afterEach(() => answers.clear());

const viewOf = (key: string, connected = true) =>
  answerViewOf({ action: answers.get(key).value, connected });

const rejected = () => Promise.reject(new Error("host gone"));

const resolved = () => Promise.resolve();

describe("answering a request in place (18-1)", () => {
  test("a failure on request A never shows under request B of the same agent session", async () => {
    const a = answerKeyOf("studio", "spike", "r1");
    const b = answerKeyOf("studio", "spike", "r2");

    await sendAnswer(a, rejected);

    expect(viewOf(a)._tag).toBe("Failed");
    expect(viewOf(b)._tag).toBe("Answerable");
  });

  test("an answered request can't be answered again while the feed still lists it", async () => {
    const a = answerKeyOf("studio", "spike", "r1");
    const calls: Array<string> = [];

    await sendAnswer(a, resolved);

    expect(isLive(viewOf(a))).toBe(false);
    await sendAnswer(a, async () => {
      calls.push("second");
    });
    expect(calls).toEqual([]);
  });

  test("a second tap while the first is sending sends nothing", async () => {
    const a = answerKeyOf("studio", "spike", "r1");
    const calls: Array<number> = [];
    let finish = () => {};

    const first = sendAnswer(a, () => {
      calls.push(1);

      return new Promise<void>((resolve) => (finish = resolve));
    });

    await sendAnswer(a, async () => {
      calls.push(2);
    });
    finish();
    await first;

    expect(calls).toEqual([1]);
  });

  test("a failed answer can be sent again", async () => {
    const a = answerKeyOf("studio", "spike", "r1");

    await sendAnswer(a, rejected);
    await sendAnswer(a, resolved);

    expect(viewOf(a)._tag).toBe("Answered");
  });

  test("only a connected, unanswered or failed request is answerable; a failure stays said", () => {
    forEveryCombination(
      { action: ["idle", "pending", "done", "failed"], connected: [true, false] },
      (input) => {
        const view = answerViewOf(input);

        expect(isLive(view)).toBe(
          input.connected && (input.action === "idle" || input.action === "failed")
        );
        expect(showsFailure(view)).toBe(input.action === "failed");
      }
    );
  });
});
