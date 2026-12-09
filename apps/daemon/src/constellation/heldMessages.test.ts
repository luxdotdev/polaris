import { expect, test } from "bun:test";
import {
  AttemptCause,
  AttemptId,
  ConstellationSettings,
  type DomainEvent,
  MessageTarget,
  PlanOperation,
  Sequence,
  SessionId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { decideConstellation } from "../engine/constellation.ts";
import {
  A,
  AT,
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
import { type ConstellationRecord, graphEvent } from "../store/constellation.ts";
import { pendingInputs } from "./delivery/messages.ts";
import { decideConstellationJournal } from "./journal.ts";
import { statusOutline } from "./status.ts";
import { HELD_PER_TASK } from "./heldMessages.ts";
import { foldLogbook } from "./logbook/fold.ts";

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
  w.step(
    decideConstellationJournal(
      w.current(),
      {
        type: "settle",
        attemptId: attempt.id,
        outcome: "lost",
        reason: "10 min silent",
      },
      ctx()
    )
  );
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

/** A's next Attempt, recovering the one before it. */
const retry = (w: World, id: string, sessionId: SessionId, ref: string) =>
  dispatch(
    w,
    draft(A, id, sessionId, AttemptCause.cases.Recover.make({ ref: AttemptId.make(ref) }))
  );

const ack = (record: ConstellationRecord, sessionId: SessionId) =>
  decideConstellationJournal(
    record,
    { type: "inputDelivered", id: [...record.messages.keys()][0]!, sessionId, turnEvents: [] },
    ctx()
  );

const cancelA = (w: World) =>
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

const tags = (log: ReadonlyArray<DomainEvent>) => log.map((e) => e._tag);

test("a held message is routed in the decision that starts the next Attempt, then delivered once", () => {
  const w = workerless();
  w.step(message(w.current(), "a1"));

  expect(pendingInputs(w.current())).toEqual([]);
  expect(statusOutline(w.current())).toContain("held for A's next Attempt");
  expect(ack(w.current(), FIRST).rejection?.findings[0]?.code).toBe("E-MESSAGE-TARGET");

  const before = w.log.length;
  retry(w, "a2", NEXT, "a1");
  expect(tags(w.log.slice(before))).toEqual(["AttemptStarted", "OperatorMessageRouted"]);
  const [input, ...rest] = pendingInputs(w.current());

  expect(rest).toEqual([]);
  expect(input?.sessionId).toBe(NEXT);
  expect(input?.text).toContain("Use the v2 feed");

  const resolved = ack(w.current(), NEXT);
  expect(tags(resolved.events)).toEqual(["WorkerInputDelivered", "OperatorMessageResolved"]);
  w.commit(resolved.events);
  expect(pendingInputs(w.current())).toEqual([]);
});

test("a held message survives a restart: the log folded again still holds it, then its route", () => {
  const w = workerless();
  w.step(message(w.current(), "a1"));
  const replayed = () => foldDecision(undefined, w.log);

  expect(statusOutline(replayed())).toContain("held for A's next Attempt");
  expect(pendingInputs(replayed())).toEqual([]);

  retry(w, "a2", NEXT, "a1");
  expect(pendingInputs(replayed()).map((i) => i.sessionId)).toEqual([NEXT]);
});

test("a routed message whose Attempt settles expires; a late ack cannot revive it", () => {
  const THIRD = SessionId.make("third-worker");
  const w = workerless();
  w.step(message(w.current(), "a1"));
  retry(w, "a2", NEXT, "a1");
  const [id] = w.current().messages.keys();
  lose(w);
  retry(w, "a3", THIRD, "a2");

  expect(pendingInputs(w.current())).toEqual([]);
  expect(statusOutline(w.current())).not.toContain("Use the v2 feed");
  expect(foldDecision(undefined, w.log).messages.size).toBe(0);

  const late = decideConstellationJournal(
    w.current(),
    { type: "inputDelivered", id: id!, sessionId: NEXT, turnEvents: [] },
    ctx()
  );

  expect(late.events).toEqual([]);
});

test("a broadcast expires only the settled recipient, not an original worker still working", () => {
  const w = workerless();
  retry(w, "a2", NEXT, "a1");
  w.step(
    decideConstellation(
      w.current(),
      C.Message.make({
        constellationId: CID,
        target: MessageTarget.cases.All.make({}),
        text: "Keep both routes for now",
      }),
      lead
    )
  );
  const [id] = w.current().messages.keys();

  lose(w);
  retry(w, "a3", NEXT, "a2");
  expect(pendingInputs(w.current()).map((input) => input.sessionId)).toEqual([OTHER]);

  const receipt = (sessionId: SessionId) =>
    decideConstellationJournal(
      w.current(),
      {
        type: "inputDelivered",
        id: id!,
        sessionId,
        turnEvents: [],
      },
      ctx()
    );

  expect(receipt(NEXT).events).toEqual([]);
  const delivered = receipt(OTHER);
  expect(tags(delivered.events)).toEqual(["WorkerInputDelivered", "OperatorMessageResolved"]);
  const resolution = delivered.events.find((e) => Predicate.isTagged(e, "OperatorMessageResolved"));
  expect(resolution?.reason).toContain("the recipient Attempt settled (A)");
  w.step(delivered);
  expect(w.current().messages.size).toBe(0);
});

test("canceling a Task closes its held messages with the reason on its Logbook", () => {
  const w = workerless();
  w.step(message(w.current(), "a1"));
  cancelA(w);

  expect(w.current().messages.size).toBe(0);
  expect(statusOutline(w.current())).not.toContain("held for A");

  const envelopes = w.log.flatMap((event, i) => {
    const graph = graphEvent(event);

    return graph === null ? [] : [{ sequence: Sequence.make(i + 1), occurredAt: AT, event: graph }];
  });

  const notes = foldLogbook(envelopes).entries.filter(
    (e) => Predicate.isTagged(e, "Note") && e.author === "polaris"
  );

  expect(notes.map((e) => [e.taskId, e.text])).toEqual([
    [A, "Task A was canceled before its next Attempt, so the held message was not delivered."],
  ]);
});

test("a Task holds at most HELD_PER_TASK messages; the next is refused with the live workers", () => {
  const w = workerless();

  for (let i = 0; i < HELD_PER_TASK; i++) w.step(message(w.current(), "a1", `Note ${i}`));
  const refused = message(w.current(), "a1").rejection?.findings[0];

  expect(refused?.code).toBe("E-HOLD-LIMIT");
  expect(refused?.fix).toContain("Live workers: B.");

  retry(w, "a2", NEXT, "a1");
  expect(pendingInputs(w.current()).map((i) => i.text.split("\n").at(-1))).toEqual(
    Array.from({ length: HELD_PER_TASK }, (_, i) => `> Note ${i}`)
  );
});

test("every remaining E-TARGET names the live workers", () => {
  const w = workerless();
  retry(w, "a2", NEXT, "a1");
  const stale = message(w.current(), "a1").rejection?.findings[0];

  expect(stale?.code).toBe("E-TARGET");
  expect(stale?.message).toContain("not Task A's latest Attempt");
  expect(stale?.fix).toContain("Live workers: B, A.");

  lose(w);
  cancelA(w);
  const canceled = message(w.current(), "a2").rejection?.findings[0];

  expect(canceled?.code).toBe("E-TARGET");
  expect(canceled?.fix).toContain("Live workers: B.");
});
