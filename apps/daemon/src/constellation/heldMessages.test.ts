import { expect, test } from "bun:test";
import {
  AttemptCause,
  AttemptId,
  ConstellationEvent,
  ConstellationSettings,
  type DomainEvent,
  MessageTarget,
  PlanOperation,
  SessionId,
  WorkerPlacement,
} from "@polaris/protocol";
import { decideConstellation } from "../engine/constellation.ts";
import {
  A,
  B,
  C,
  CID,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
  task,
} from "../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { pendingInputs } from "./delivery/messages.ts";
import { decideConstellationJournal } from "./journal.ts";
import { statusOutline } from "./status.ts";

const FIRST = SessionId.make("first-worker");

const NEXT = SessionId.make("next-worker");

const OTHER = SessionId.make("b-worker");

type Decision = ReturnType<typeof decideConstellation>;

/** Every committed event is logged, so the record can be folded again as a restart does. */
const world = () => {
  const log: Array<DomainEvent> = [];
  let record: ConstellationRecord | undefined;

  const commit = (events: ReadonlyArray<DomainEvent>) => {
    log.push(...events);
    record = foldDecision(record, events);
  };

  const step = (decision: Decision) => {
    if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));
    commit(decision.events);
  };

  return { log, step, commit, current: () => record! };
};

type World = ReturnType<typeof world>;

const lead = ctx({ binding: { kind: "session", sessionId: LEAD } });

const plan = (w: World) =>
  w.step(
    decideConstellation(
      undefined,
      C.Plan.make({
        constellationId: CID,
        start: {
          name: "Build",
          workspaceId: WS,
          leadSessionId: LEAD,
          settings: new ConstellationSettings({}),
        },
        operations: [task(A), task(B)].map((t) => PlanOperation.cases.Add.make({ task: t })),
      }),
      ctx()
    )
  );

const dispatch = (w: World, attempt: ReturnType<typeof draft>) =>
  w.step(
    decideConstellation(
      w.current(),
      C.Dispatch.make({
        constellationId: CID,
        tasks: [
          {
            taskId: attempt.taskId,
            worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
          },
        ],
      }),
      ctx({ attempts: [attempt] })
    )
  );

const lose = (w: World) => {
  const attempt = w.current().graph.attempts.findLast((a) => a.taskId === A)!;
  w.commit([
    ConstellationEvent.cases.AttemptSettled.make({
      constellationId: CID,
      revision: w.current().graph.revision + 1,
      attemptId: attempt.id,
      attemptRevision: attempt.revision + 1,
      outcome: "lost",
      reason: "10 min silent",
    }),
  ]);
};

const message = (record: ConstellationRecord, attemptId: string, text = "Use the v2 feed") =>
  decideConstellation(
    record,
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Worker.make({
        attemptId: record.graph.attempts.find((a) => a.id === attemptId)!.id,
      }),
      text,
    }),
    lead
  );

/** A planned with B working and A's first Attempt lost: A has no worker. */
const workerless = () => {
  const w = world();
  plan(w);
  dispatch(w, draft(B, "b1", OTHER));
  dispatch(w, draft(A, "a1", FIRST));
  lose(w);

  return w;
};

const delivered = (record: ConstellationRecord, sessionId: SessionId) =>
  decideConstellationJournal(
    record,
    { type: "inputDelivered", id: [...record.messages.keys()][0]!, sessionId, turnEvents: [] },
    ctx()
  );

test("a message to a workerless Task is held, then delivered to its next Attempt and resolved", () => {
  const w = workerless();
  w.step(message(w.current(), "a1"));

  expect(pendingInputs(w.current())).toEqual([]);
  expect(statusOutline(w.current())).toContain("held for A's next Attempt");
  expect(delivered(w.current(), FIRST).rejection?.findings[0]?.code).toBe("E-MESSAGE-TARGET");

  dispatch(w, draft(A, "a2", NEXT, AttemptCause.cases.Recover.make({ ref: AttemptId.make("a1") })));
  const [input, ...rest] = pendingInputs(w.current());

  expect(rest).toEqual([]);
  expect(input?.sessionId).toBe(NEXT);
  expect(input?.text).toContain("Use the v2 feed");

  const resolved = delivered(w.current(), NEXT);
  expect(resolved.events.map((e) => e._tag)).toEqual([
    "WorkerInputDelivered",
    "OperatorMessageResolved",
  ]);
  w.commit(resolved.events);
  expect(pendingInputs(w.current())).toEqual([]);
});

test("a held message survives a restart: the log folded again still holds it, then routes it", () => {
  const w = workerless();
  w.step(message(w.current(), "a1"));
  const replayed = () => foldDecision(undefined, w.log);

  expect(replayed().messages.size).toBe(1);
  expect(pendingInputs(replayed())).toEqual([]);

  dispatch(w, draft(A, "a2", NEXT, AttemptCause.cases.Recover.make({ ref: AttemptId.make("a1") })));
  expect(pendingInputs(replayed()).map((i) => i.sessionId)).toEqual([NEXT]);
});

test("a message is refused only when no Attempt will hear it, and the refusal names live workers", () => {
  const w = workerless();
  dispatch(w, draft(A, "a2", NEXT, AttemptCause.cases.Recover.make({ ref: AttemptId.make("a1") })));
  const stale = message(w.current(), "a1").rejection?.findings[0];

  expect(stale?.code).toBe("E-TARGET");
  expect(stale?.message).toContain("not Task A's latest Attempt");

  lose(w);
  w.step(
    decideConstellation(
      w.current(),
      C.Plan.make({
        constellationId: CID,
        operations: [
          PlanOperation.cases.Cancel.make({
            taskId: A,
            revision: w.current().graph.tasks.find((t) => t.id === A)!.revision,
          }),
        ],
      }),
      lead
    )
  );
  const canceled = message(w.current(), "a2").rejection?.findings[0];

  expect(canceled?.code).toBe("E-TARGET");
  expect(canceled?.fix).toContain("Message a live worker (B)");
});
