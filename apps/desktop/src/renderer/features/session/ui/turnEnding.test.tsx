/** How the last Turn ended (12-1): one view decides the limit card, the line and its one action. */
import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { Row } from "../model/conversation.ts";
import type { UsageLimit } from "./LimitCard.tsx";
import { ConversationRow, type RowContext } from "./rows.tsx";
import { endingOf } from "./turnEnding.tsx";

afterEach(cleanup);

type EndingRow = Extract<Row, { kind: "ending" }>;

const LIMIT: UsageLimit = { resetsAt: null, resumeAtReset: false, onSetResumeAtReset: () => {} };

const ending = (patch: Partial<EndingRow>): EndingRow => ({
  kind: "ending",
  key: "t-7:ending",
  turnId: "t-7",
  number: 7,
  status: "interrupted",
  canContinue: false,
  canRetry: false,
  ...patch,
});

const shown = (row: EndingRow, limit: UsageLimit | null = null) => {
  const ctx: Pick<RowContext, "state" | "harness" | "limit" | "onContinue" | "onRetry"> = {
    state: "idle",
    harness: "claude",
    limit,
    onContinue: () => {},
    onRetry: () => {},
  };

  // SAFETY: an ending row reads only `state`, `harness`, `limit`, `onContinue` and `onRetry`.
  render(<ConversationRow row={row} ctx={ctx as RowContext} />);
};

const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);

test("a failed Turn never offers Continue, even when the row says it can continue", () => {
  shown(ending({ status: "failed", canContinue: true, canRetry: true }));

  expect(screen.getByTestId("turn-ending").textContent).toContain("Turn 7 failed");
  expect(buttons()).toEqual(["Retry"]);
});

test("an interrupted Turn offers Continue alone, never Retry beside it", () => {
  shown(ending({ status: "interrupted", canContinue: true, canRetry: true }));

  expect(buttons()).toEqual(["Continue"]);
});

test("a failed Turn draws the failed mark alone, never the needs-you tile beside it", () => {
  shown(ending({ status: "failed", canContinue: true, canRetry: true }));
  const row = screen.getByTestId("turn-ending");

  expect(row.querySelectorAll(".text-failed")).toHaveLength(1);
  expect(row.querySelector(".text-needs-you")).toBeNull();
});

test("a Limited session's last interrupted Turn ends with the usage-limit card", () => {
  shown(ending({ status: "interrupted", canContinue: true }), LIMIT);

  expect(screen.queryByTestId("limit-card")).not.toBeNull();
});

test("an earlier Turn of a Limited session reads as it ended, with no action", () => {
  shown(ending({ status: "interrupted" }), LIMIT);

  expect(screen.queryByTestId("limit-card")).toBeNull();
  expect(screen.getByTestId("turn-ending").textContent).toBe("Turn 7 was interrupted");
  expect(buttons()).toEqual([]);
});

test("Continue shows exactly for the last interrupted Turn, Retry for the last failed one, neither once archived", () => {
  forEveryCombination(
    {
      status: ["interrupted", "failed"],
      canContinue: [false, true],
      canRetry: [false, true],
      limit: [null, LIMIT],
      archived: [false, true],
    },
    (input) => {
      const view = endingOf(input);
      const continues = !input.archived && input.status === "interrupted" && input.canContinue;
      const retries = !input.archived && input.status === "failed" && input.canRetry;

      // The limit card is how a Limited session's continuable Turn ends; it carries Continue.
      expect(Predicate.isTagged(view, "Limit")).toBe(continues && input.limit !== null);
      expect(Predicate.isTagged(view, "Continue")).toBe(continues && input.limit === null);
      expect(Predicate.isTagged(view, "Retry")).toBe(retries);
      expect(Predicate.isTagged(view, "Ended")).toBe(!continues && !retries);

      if (Predicate.isTagged(view, "Ended")) expect(view.status).toBe(input.status);

      if (Predicate.isTagged(view, "Limit")) expect(view.limit).toBe(LIMIT);
    }
  );
});
