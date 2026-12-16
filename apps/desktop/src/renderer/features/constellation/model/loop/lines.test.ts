import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { type EndConfirm, LoopLines, loopLinesOf } from "./lines.ts";
import type { LoopAction } from "./view.ts";

const STOPPED: ReadonlyArray<LoopAction> = ["raise-cap", "end"];

/** An offer without End (a stop End isn't offered at): the confirm can never show on it. */
const NO_END: ReadonlyArray<LoopAction> = ["raise-cap"];

const OFFERS = { none: [], stopped: STOPPED, "no end": NO_END } as const;

const domains = {
  status: ["running", "capped"],
  round: [3, 4],
  earlier: [false, true],
  lead: [false, true],
  actions: [false, true],
  offers: ["none", "stopped", "no end"],
  confirm: ["none", "this stop", "an earlier round", "another status", "another loop"],
  aside: [null, "checked after C1"],
  note: [null, "Stopped at the cap"],
} as const;

const confirmOf = (
  kind: (typeof domains.confirm)[number],
  at: { round: number; status: EndConfirm["status"] }
): EndConfirm | null => {
  if (kind === "none") return null;

  return {
    taskId: kind === "another loop" ? "L2" : "L1",
    round: kind === "an earlier round" ? at.round - 1 : at.round,
    status:
      kind === "another status" ? (at.status === "capped" ? "unchecked" : "capped") : at.status,
  };
};

test("End's confirm shows exactly when End is offered at the stop it was asked on (02-7)", () => {
  forEveryCombination(domains, (input) => {
    const offers = OFFERS[input.offers];

    const lines = loopLinesOf({
      view: {
        taskId: "L1",
        round: input.round,
        status: input.status,
        actions: offers,
        earlier: input.earlier,
        aside: input.aside,
        note: input.note,
      },
      lead: input.lead,
      actions: input.actions,
      confirm: confirmOf(input.confirm, input),
    });

    // Only the Lead, on a row with actions, at the current Round, is offered anything.
    const offered = input.lead && input.actions && !input.earlier && offers.length > 0;
    const confirming = offered && input.offers === "stopped" && input.confirm === "this stop";

    expect(LoopLines.$is("ConfirmingEnd")(lines)).toBe(confirming);
    expect(LoopLines.$is("Acting")(lines)).toBe(offered && !confirming);
    expect(LoopLines.$is("Reading")(lines)).toBe(!offered);

    // Each keeps the reading's aside or note it shows; an earlier Round keeps the way back.
    expect(lines).toEqual(
      LoopLines.$match(lines, {
        Reading: () =>
          LoopLines.Reading({ aside: input.aside, note: input.note, back: input.earlier }),
        Acting: () => LoopLines.Acting({ actions: offers, note: input.note }),
        ConfirmingEnd: () => LoopLines.ConfirmingEnd({ aside: input.aside }),
      })
    );
  });
});
