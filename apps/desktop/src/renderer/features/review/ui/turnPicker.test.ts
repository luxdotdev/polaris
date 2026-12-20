import { TurnId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { ReviewTurn, TurnPick } from "../data/source.ts";
import { turnPickerOf } from "./turnPicker.ts";

const turnOf = (number: number): ReviewTurn => ({
  id: TurnId.make(`t${number}`),
  number,
  prompt: null,
  turns: [
    {
      id: TurnId.make(`t${number}`),
      index: number,
      prompt: "",
      checkpointBefore: null,
      checkpointAfter: null,
      status: "completed",
    },
  ],
});

const TURNS = [1, 2, 3, 4, 5, 6, 7].map(turnOf);

test("the Review is narrowed to a Turn exactly when the picker shows that Turn checked", () => {
  forEveryCombination(
    {
      // How many of the latest Turns are pending.
      pending: [0, 1, 2, 4, 7],
      // The pick: every Turn, an old one, the newest, or one the session doesn't have.
      pick: ["all", "t1", "t3", "t7", "t-gone"],
    },
    ({ pending, pick }) => {
      const shown = pending === 0 ? TURNS : TURNS.slice(-pending);

      const asked: TurnPick =
        pick === "all" ? { kind: "all" } : { kind: "turn", turnId: TurnId.make(pick) };

      const view = turnPickerOf(asked, TURNS, shown);

      const narrowed: string | null = view.pick.kind === "turn" ? view.pick.turnId : null;
      const checkedTurn = view.shown && view.value !== "all" ? view.value : null;

      expect(narrowed).toBe(checkedTurn);
      // The checked value is always one of the options.
      expect(view.options.map((o) => o.value)).toContain(view.value);
      // A pick the session has is kept; one it doesn't have widens to every Turn.
      expect(narrowed).toBe(pick === "all" || pick === "t-gone" ? null : pick);
      // The picker shows exactly when there's a choice: a pick to widen, or several Turns.
      expect(view.shown).toBe(narrowed !== null || shown.length > 1);
    }
  );
});

test("options run oldest to newest, then All, with a picked older Turn in order", () => {
  const view = turnPickerOf({ kind: "turn", turnId: TurnId.make("t1") }, TURNS, TURNS);

  expect(view.options.map((o) => o.label)).toEqual(["1", "4", "5", "6", "7", "All 7 turns"]);
});

test("with one pending Turn a picked accepted Turn sits beside All, worded in the singular", () => {
  const view = turnPickerOf({ kind: "turn", turnId: TurnId.make("t3") }, TURNS, TURNS.slice(-1));

  expect(view.options.map((o) => o.label)).toEqual(["3", "All 1 turn"]);
});
