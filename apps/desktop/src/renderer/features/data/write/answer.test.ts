import { expect, test } from "bun:test";
import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { CardView, cardViewOf } from "./answer.ts";

const ALLOWED = { kind: "allowed" } as const;

const DENIED = { kind: "denied", reason: "Use EUR" } as const;

test("the Daemon's outcome wins; an accepted answer settles; in flight the card names which answer it sends", () => {
  forEveryCombination(
    {
      outcome: [null, ALLOWED, DENIED],
      answer: ACTION_STATES,
      sent: [null, ALLOWED, DENIED],
      sending: ["run", "deny", null],
      denyOpen: [false, true],
    },
    (input) => {
      const view = cardViewOf(input);
      const open = input.outcome === null;

      // The Daemon's word always shows.
      if (!open) {
        expect(view._tag).toBe("Settled");

        return expect(view).toMatchObject({ outcome: input.outcome });
      }

      // Accepted here and not yet decided by the Daemon: the card shows what was sent.
      if (input.answer === "done" && input.sent !== null)
        return expect(view).toEqual(CardView.Settled({ outcome: input.sent }));

      // Idle, refused, or done without a value: Run and Deny are offered again.
      if (input.answer !== "pending")
        return expect(view).toEqual(CardView.Asking({ denyOpen: input.denyOpen }));

      // In flight: Denying only for a Deny, whatever asks for the reason meanwhile.
      expect(view).toEqual(CardView.Sending({ answer: input.sending === "deny" ? "deny" : "run" }));
    }
  );
});
