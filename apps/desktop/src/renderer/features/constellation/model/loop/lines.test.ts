import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { type EndConfirm, LoopLines, loopLinesOf } from "./lines.ts";
import type { LoopAction } from "./view.ts";

const STOPPED: ReadonlyArray<LoopAction> = ["raise-cap", "end"];

const domains = {
  status: ["running", "exited", "capped", "unchecked", "ended"],
  round: [3, 4],
  earlier: [false, true],
  lead: [false, true],
  actions: [false, true],
  confirm: ["none", "this stop", "an earlier round", "another status", "another loop"],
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
    const stopped = input.status === "capped" || input.status === "unchecked";
    const actions = stopped && !input.earlier ? STOPPED : [];

    const lines = loopLinesOf({
      view: {
        taskId: "L1",
        round: input.round,
        status: input.status,
        actions,
        earlier: input.earlier,
        aside: "checked after C1",
        note: input.note,
      },
      lead: input.lead,
      actions: input.actions,
      confirm: confirmOf(input.confirm, input),
    });

    const offered = input.lead && input.actions && actions.length > 0;

    expect(LoopLines.$is("ConfirmingEnd")(lines)).toBe(offered && input.confirm === "this stop");
    expect(LoopLines.$is("Acting")(lines)).toBe(offered && input.confirm !== "this stop");

    // An earlier Round always keeps its span note and the way back.
    if (input.earlier)
      expect(lines).toEqual(
        LoopLines.Reading({ aside: "checked after C1", note: input.note, back: true })
      );
  });
});
