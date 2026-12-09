import { describe, expect, test } from "bun:test";
import { merged } from "../../constellation/model/fold.ts";
import type { ConstellationRecord, ProjectionData } from "../../constellation/model/index.ts";
import { attempt, worker } from "../../constellation/preview/graph.ts";
import { session } from "../../constellation/preview/sessions.ts";
import { approvalIn, APPROVING, entry, fixtureRecord, fixtureSessions } from "./fixture.ts";
import { leadSummary } from "./index.ts";
import { railOf, type Sessions } from "./rail.ts";

const QUIET = "B17";

const rowOf = (record: ConstellationRecord, sessions: Sessions, taskId: string) =>
  railOf(record, sessions).tasks.find((r) => r.task.id === taskId);

const withSession = (id: string, e: ReturnType<typeof entry>): Sessions =>
  new Map([...fixtureSessions(), [id, e]]);

const idleTurn: NonNullable<ProjectionData["liveness"]> = {
  current: null,
  lastOutputAt: null,
  contextPercent: null,
  queuedInput: 0,
  activeTurn: false,
};

describe("worker facts on Mission Control's rail match the Constellation tab's", () => {
  test("a worker that went quiet after its nudge stopped without claiming: it needs you", () => {
    const nudged = attempt({
      taskId: QUIET,
      state: "working",
      minutes: 30,
      n: 2,
      nudgedMinutesAgo: 10,
    });

    const record = fixtureRecord({ attempts: [nudged] });
    const sessions = withSession(worker(QUIET), entry(session(worker(QUIET), { state: "idle" })));

    expect(rowOf(record, sessions, QUIET)?.look.bucket).toBe("needs-you");
    expect(leadSummary(record, sessions).progress.needsYou).toBe(4);
  });

  test("a working Attempt with no Turn in flight is waiting, never working", () => {
    const record = fixtureRecord();

    const quiet = {
      ...record,
      projections: record.projections.map((p) =>
        p.taskId === QUIET ? merged(p, { liveness: idleTurn }) : p
      ),
    };

    expect(rowOf(quiet, fixtureSessions(), QUIET)?.look.bucket).toBe("waiting");
  });

  test("a Secret Request reads as one, and the worker's Harness and Model show", () => {
    const secret = entry(session(worker(APPROVING), { title: APPROVING }), [
      approvalIn(worker(APPROVING), "secret"),
    ]);

    const row = rowOf(fixtureRecord(), withSession(worker(APPROVING), secret), APPROVING);

    expect(row?.look.attention).toMatchObject({ kind: "approval", secret: true });
    expect([row?.harness, row?.actor]).toEqual(["codex", "codex · gpt-6.1-sol"]);
  });

  test("a Gate shows the Lead's own Harness and Model", () => {
    const gate = rowOf(fixtureRecord(), fixtureSessions(), "G1");

    expect([gate?.harness, gate?.actor]).toEqual(["claude", "lead · opus"]);
  });
});
