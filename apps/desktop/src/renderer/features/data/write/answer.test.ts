import { expect, test } from "bun:test";
import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { cardViewOf } from "./answer.ts";

const ALLOWED = { kind: "allowed" } as const;

const DENIED = { kind: "denied", reason: "Use EUR" } as const;

test("the Daemon's outcome wins; an answer settles the card only once accepted, and nothing sends twice", () => {
  forEveryCombination(
    {
      outcome: [null, ALLOWED, DENIED],
      answer: ACTION_STATES,
      sent: [null, ALLOWED, DENIED],
      denyOpen: [false, true],
    },
    (input) => {
      const view = cardViewOf(input);

      // The Daemon's word always shows.
      if (input.outcome !== null) expect(view).toMatchObject({ outcome: input.outcome });
      // An answer in flight or refused never reads as settled, and in flight nothing more is sent.
      else if (input.answer !== "done") expect(view._tag).toBe("Asking");

      if (input.outcome === null && input.answer === "pending")
        expect(view).toMatchObject({ sending: true });
    }
  );
});
