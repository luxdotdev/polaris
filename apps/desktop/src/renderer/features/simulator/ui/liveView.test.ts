import { expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { SimulatorStatus } from "../connection.ts";
import { type Attach, LiveView, liveViewOf, statusAt } from "./liveView.ts";

const attaches: ReadonlyArray<Attach> = [
  { kind: "starting" },
  { kind: "attached", port: 41_001, token: "token-b" },
  { kind: "failed", detail: "The hub didn't start." },
];

test("the pane streams whenever the hub is up and the stream hasn't failed, from the newest Attached", () => {
  forEveryCombination(
    {
      attach: attaches,
      phase: [null, "connecting", "live", "reconnecting", "failed"],
      detail: [null, "The hub went away."],
      painted: [false, true],
      restarting: [false, true],
    },
    (input) => {
      const view = liveViewOf(input);
      const failed = input.attach.kind === "failed" || input.phase === "failed";

      expect(LiveView.$is("Failed")(view)).toBe(failed);

      if (!failed && input.attach.kind === "attached")
        expect(LiveView.$is("Streaming")(view) && [view.port, view.token]).toEqual([
          41_001,
          "token-b",
        ]);

      if (LiveView.$is("Streaming")(view) && input.phase === "live" && !input.restarting)
        expect(view.reconnecting).toBe(false);
    }
  );
});

const status = (phase: SimulatorStatus["phase"]): SimulatorStatus => ({
  phase,
  stalled: false,
  screen: { width: 1080, height: 2424 },
  format: "annexb",
  orientation: null,
  detail: phase === "failed" ? "The hub went away." : null,
});

test("Restart drops a failed stream's status, and only that: a mounted stream keeps its frame", () => {
  forEveryCombination(
    {
      phase: ["connecting", "live", "reconnecting", "failed"],
      reportedAt: [0, 1],
    },
    ({ phase, reportedAt }) => {
      const shown = statusAt({ epoch: reportedAt, status: status(phase) }, 1);
      const stale = phase === "failed" && reportedAt === 0;

      expect(shown === null).toBe(stale);
    }
  );
});
