import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { draftMachine } from "./draft.ts";
import { foldShown, sendCommentsOf } from "./session.ts";

const machine = draftMachine<"A" | "B", { readonly finding: string | null }>({ finding: null });

const EVENTS = [
  { type: "open", anchor: "A" },
  { type: "open", anchor: "B" },
  { type: "open", anchor: "B", seed: { text: "From the finding", extra: { finding: "F1" } } },
  { type: "edit", text: "" },
  { type: "edit", text: "Why twice?" },
  { type: "edit", extra: { finding: "F2" } },
  { type: "close" },
  { type: "send" },
  { type: "succeed" },
  { type: "fail", message: "The Host is offline" },
] as const;

const NO_IDS: ReadonlyArray<string> = [];

const C1: ReadonlyArray<string> = ["c1"];

const C2: ReadonlyArray<string> = ["c2"];

const walk = walkMachine(machine, { events: [...EVENTS] });

test("every phase of a draft is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["closed", "writing", "sending"])
  );
});

test("a draft sends exactly from writing with text in it", () => {
  for (const { state, event, nextState } of walk.edges)
    expect(state.value !== "sending" && nextState.value === "sending").toBe(
      state.value === "writing" && event.type === "send" && state.context.text.trim() !== ""
    );
});

test("while it sends, nothing but the Host's answer changes it", () => {
  for (const { state, event, nextState } of walk.edges)
    if (state.value === "sending" && event.type !== "succeed" && event.type !== "fail")
      expect(nextState).toBe(state);
});

test("a refusal comes back to the draft it sent, text and place unchanged", () => {
  for (const { state, event, nextState } of walk.edges)
    if (state.value === "sending" && event.type === "fail")
      expect([nextState.value, nextState.context]).toEqual([
        "writing",
        { ...state.context, error: "The Host is offline" },
      ]);
});

test("an open without a seed moves the draft and keeps its text; a seed replaces it", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (state.value !== "writing" || event.type !== "open") continue;

    expect(nextState.context.anchor).toBe(event.anchor);
    const seed = "seed" in event ? event.seed : undefined;

    expect(nextState.context.text).toBe(
      seed === undefined ? state.context.text : (seed.text ?? "")
    );
  }
});

test("the draft closes exactly on Close while writing or an answer that took it", () => {
  for (const { state, event, nextState } of walk.edges)
    expect(state.value !== "closed" && nextState.value === "closed").toBe(
      (state.value === "writing" && event.type === "close") ||
        (state.value === "sending" && event.type === "succeed")
    );
});

test("the comments fold shows exactly when opened, or untouched with a draft on the message", () => {
  forEveryCombination(
    { open: [null, false, true], drafting: [false, true] },
    ({ open, drafting }) =>
      expect(foldShown(open, drafting)).toBe(open === true || (open === null && drafting))
  );
});

test("Send as turn's refusal shows exactly while a Comment it tried is still unsent", () => {
  forEveryCombination(
    {
      send: ["idle", "pending", "done", "failed"] as const,
      tried: [NO_IDS, C1],
      unsent: [NO_IDS, C1, C2],
      chosen: [0, 1],
    },
    ({ send, tried, unsent, chosen }) => {
      const view = sendCommentsOf({
        send,
        refusal: send === "failed" ? { message: "The Host is offline", ids: tried } : null,
        unsent,
        chosen,
      });

      expect(view.error !== null).toBe(
        send === "failed" && tried.some((id) => unsent.includes(id))
      );
      expect(view.canSend).toBe(send !== "pending" && chosen > 0);
    }
  );
});
