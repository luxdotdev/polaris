import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { Effect } from "effect";
import { CID } from "../../engine/constellation.testing.ts";
import { CleanupReports } from "./reports.ts";

type Completion = { readonly op: "complete"; readonly sequence: number };

const reports = host<CleanupReports["Service"], Completion, number, string | null>({
  open: () => Effect.runPromise(CleanupReports.pipe(Effect.provide(CleanupReports.layer))),
  act: (app, { sequence }) =>
    Effect.runPromise(
      app
        .record(CID, sequence, [
          { taskId: String(sequence), worktree: `/trees/${sequence}`, removed: true, reason: null },
        ])
        .pipe(Effect.as(sequence))
    ),
  observe: (app) =>
    Effect.runPromise(Effect.map(app.last(CID), (result) => result?.[0]?.taskId ?? null)),
});

export default test<Completion, { newest: number | null }, { reports: typeof reports }>({
  id: "cleanup-report-order",
  maxSteps: 8,
  concurrency: 2,
  hosts: { reports },
  state: () => ({ newest: null }),
  choices: () => [choice({ op: "complete", sequence: 1 }), choice({ op: "complete", sequence: 2 })],
  act(w, completion) {
    w.hosts.reports.send(completion);
  },
  reply(w, { action: { sequence } }) {
    if (w.state.newest === null || sequence > w.state.newest) w.state.newest = sequence;
  },
  check(w) {
    expect(w.snapshots.reports, "status-follows-commit-order").toEqual(
      w.state.newest === null ? null : String(w.state.newest)
    );
  },
});
