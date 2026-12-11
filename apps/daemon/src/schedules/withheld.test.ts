import { expect, test } from "bun:test";
import { Attempt, Constellation, Inspection, SessionId } from "@polaris/protocol";
import { attemptData, graphData } from "../constellation/data.ts";
import { graphsOf, ONE, sweeping } from "../constellation/sweeps/testing.ts";
import { emptyModel } from "../store/model.ts";
import { scheduleWithheld } from "./withheld.ts";

const INSPECTOR = SessionId.make("inspector");

const STRANGER = SessionId.make("someone-else");

/** The paired Sweep as it runs, its first Attempt in review under a pending Inspection. */
const inspected = () => {
  const record = sweeping();
  const [first, ...rest] = record.graph.attempts;

  const reviewed = new Attempt({
    ...attemptData(first!),
    state: "review",
    inspection: new Inspection({
      id: "inspection-1",
      sessionId: INSPECTOR,
      head: "abc123",
      accept: false,
      state: "pending",
      reason: null,
      startedAt: "2026-12-10T15:00:00.000Z",
      endedAt: null,
    }),
  });

  return {
    ...record,
    graph: new Constellation({ ...graphData(record.graph), attempts: [reviewed, ...rest] }),
  };
};

// V-327: the withholding lived only in the MCP catalog; the policy now reads it from the model.
test("a pair of a running paired Sweep and a pending Inspector may schedule nothing; others may", () => {
  const model = { ...emptyModel, constellations: graphsOf(inspected()) };

  expect(scheduleWithheld(model, ONE)).toContain("paired Sweeps and works alone");
  expect(scheduleWithheld(model, INSPECTOR)).toBe(
    "This session is an Inspector: it gives its verdict and schedules nothing."
  );
  expect(scheduleWithheld(model, STRANGER)).toBeNull();
});
