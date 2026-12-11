import { describe, expect, test } from "bun:test";
import { BackgroundTask } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { rowEntry } from "../../features/session/model/watchRuns.ts";
import { hostModel } from "../../routes/fixtures.testing.ts";
import { needsYou } from "../../routes/topBar.ts";
import type { SessionEntry } from "../../store/hostModel.ts";
import { approval } from "../../store/fixtures.testing.ts";
import { RowView, rowLabel, rowState, rowTone, sessionRowOf } from "./sessionRowView.ts";

const STATES = [
  "starting",
  "working",
  "needs-you",
  "idle",
  "in-terminal",
  "dormant",
  "failed",
  "limited",
  "archived",
] as const;

const base = (() => {
  const found = [
    ...hostModel([{ id: "w", sessions: [{ id: "s", state: "idle" }] }]).sessions.values(),
  ][0];

  if (found === undefined) throw new Error("fixture has no session");

  return found;
})();

const TASK = new BackgroundTask({ id: "a", kind: "subagent", description: "Explore the store" });

const NONE = { subagents: [], tasks: [] };

const SOME = { subagents: [], tasks: [TASK] };

describe("a session row (16-4)", () => {
  test("every part of the row reads one view, over all 288 combinations", () => {
    forEveryCombination(
      {
        state: STATES,
        asks: [false, true],
        dismissed: [false, true],
        watchTurn: [false, true],
        waiting: [NONE, SOME],
        activity: [null, "Reading store.ts"],
      },
      ({ state, asks, dismissed, watchTurn, waiting, activity }) => {
        const live: SessionEntry = {
          ...base,
          session: { ...base.session, state },
          pendingApprovals: asks ? [approval] : [],
          watchTurn,
        };

        const entry = rowEntry(live);
        const view = sessionRowOf({ entry, dismissed, activity, waiting });
        const loud = needsYou(entry) && !dismissed;

        // Tile, tone and hover card are loud exactly together, and only when not dismissed.
        expect(RowView.$is("NeedsYou")(view)).toBe(loud);
        expect(rowState(view) === "needs-you").toBe(loud);
        expect(rowTone(view) === "needs-you").toBe(loud);

        // The line asks for the approval only on a loud row.
        if (view.line.includes("Run bun test")) expect(loud).toBe(true);

        // A dismissed row never reads Failed in its line or its tile.
        if (dismissed) expect([rowState(view), view.line]).not.toContain("failed");

        if (dismissed) expect(view.line).not.toBe("Failed");
        // "waiting" is said exactly when the hover lists the wait, on a row shown idle.
        expect(rowLabel(view) === "waiting").toBe(RowView.$is("Waiting")(view));

        if (RowView.$is("Waiting")(view)) expect(rowState(view)).toBe("idle");

        // A Watch Turn's Working session reads idle in every part.
        if (watchTurn && state === "working" && !loud) expect(rowState(view)).toBe("idle");
      }
    );
  });
});
