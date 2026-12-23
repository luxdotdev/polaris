import { expect, test } from "bun:test";
import {
  DomainEvent,
  MessageTarget,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
  Turn,
  TurnId,
  TurnTrigger,
  type ConstellationCommand,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { pendingInputs } from "../constellation/delivery/messages.ts";
import {
  decideConstellationJournal,
  type ConstellationJournalInput,
} from "../constellation/journal.ts";
import { decideConstellation } from "../engine/constellation.ts";
import {
  A,
  AT,
  B,
  C,
  CID,
  LEAD,
  WS,
  apply,
  claimed,
  ctx,
  dispatched,
  draft,
  foldDecision,
  planned,
  report,
  task,
} from "../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import {
  emptyReference,
  foldReference,
  observeFold,
  observeReference,
} from "./constellation.reference.testing.ts";

const journal = (record: ConstellationRecord, input: ConstellationJournalInput) =>
  decideConstellationJournal(record, input, ctx());

const digest = (record: ConstellationRecord) => {
  const turn = new Turn({
    id: TurnId.make("digest"),
    sessionId: LEAD,
    index: 0,
    prompt: "Review the Claim",
    attachments: [],
    model: null,
    effort: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: AT,
    endedAt: null,
    trigger: TurnTrigger.cases.ConstellationDigest.make({ constellationId: CID }),
  });

  return {
    type: "notified",
    leadSessionId: LEAD,
    items: record.graph.pendingNotifications.map(({ id }) => id),
    turnId: turn.id,
    turnEvents: [DomainEvent.cases.TurnStarted.make({ turn })],
  } satisfies ConstellationJournalInput;
};

const expectDelivered = (record: ConstellationRecord, input: ReturnType<typeof digest>) => {
  const decision = journal(record, input);
  expect(decision.rejection).toBeNull();
  expect(decision.events.map((e) => e._tag)).toEqual(["TurnStarted", "LeadNotified"]);
  const after = foldDecision(record, decision.events);
  expect([...after.delivered]).toEqual(input.items);
  expect(after.graph.pendingNotifications).toEqual([]);
};

test("the reference fold sees only queued notification IDs in a digest", () => {
  const ref = emptyReference();
  let record: ConstellationRecord | undefined;

  const commit = (events: ReadonlyArray<DomainEvent>) => {
    foldReference(ref, events);
    record = foldDecision(record, events);
    expect(observeFold(record)).toEqual(observeReference(ref));

    return record;
  };

  const command = (input: ConstellationCommand, context = ctx()) => {
    const decision = decideConstellation(record, input, context);
    expect(decision.rejection).toBeNull();

    return commit(decision.events);
  };

  const attempt = draft();
  const claim = report();

  command(
    C.Plan.make({
      constellationId: CID,
      start: { name: "Delivery", workspaceId: WS, leadSessionId: LEAD, settings: ctx().defaults },
      operations: [PlanOperation.cases.Add.make({ task: task(A) })],
    })
  );
  command(C.Dispatch.make({ constellationId: CID }), ctx({ attempts: [attempt] }));

  const reviewing = command(
    C.WorkerClaim.make({ constellationId: CID, attemptId: attempt.id, claim }),
    ctx({
      binding: { kind: "session", sessionId: attempt.sessionId },
      claimProbe: { dirtyPaths: [], branch: claim.branch, head: claim.head },
    })
  );

  const pending = [...ref.pending];
  expect(pending.length).toBeGreaterThan(0);

  const input = digest(reviewing);

  const afterInvalid = commit(
    journal(reviewing, { ...input, items: [...pending, "unknown-notification"] }).events
  );

  expect([...ref.pending]).toEqual(pending);
  expect(ref.delivered.size).toBe(0);

  commit(journal(afterInvalid, { ...input, items: pending }).events);
  expect(ref.pending.size).toBe(0);
  expect([...ref.delivered]).toEqual(pending);
});

test("a paused Constellation keeps its digest queued until it resumes", () => {
  const running = claimed();
  const input = digest(running);
  expect(input.items.length).toBeGreaterThan(0);

  const paused = apply(
    running,
    C.SetState.make({
      constellationId: CID,
      action: SetConstellationStateAction.cases.Pause.make({}),
    })
  );

  const refused = journal(paused, input);
  expect(refused.rejection?.findings.map((f) => f.code)).toEqual(["E-DELIVERY-LEAD"]);
  expect(refused.events).toEqual([]);

  const resumed = apply(
    foldDecision(paused, refused.events),
    C.SetState.make({
      constellationId: CID,
      action: SetConstellationStateAction.cases.Resume.make({}),
    })
  );

  expectDelivered(resumed, input);
});

test("a repeated worker acknowledgement adds no receipt while another recipient is pending", () => {
  const first = draft();
  const second = draft(B, "b1", SessionId.make("worker-b"));
  const running = dispatched(dispatched(planned([task(A), task(B)]), first), second);

  const queued = apply(
    running,
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.All.make({}),
      text: "Use the updated fixture.",
    }),
    ctx({ binding: { kind: "session", sessionId: LEAD } })
  );

  const [id] = queued.messages.keys();

  if (id === undefined) throw new Error("expected a queued broadcast");

  const ack = (record: ConstellationRecord, sessionId: SessionId) =>
    journal(record, { type: "inputDelivered", id, sessionId, turnEvents: [] });

  const firstAck = ack(queued, first.sessionId);
  expect(firstAck.rejection).toBeNull();
  const partial = foldDecision(queued, firstAck.events);
  expect(pendingInputs(partial).map((input) => input.sessionId)).toEqual([second.sessionId]);

  const retry = ack(partial, first.sessionId);
  expect(retry.rejection).toBeNull();
  expect(retry.events).toEqual([]);

  const secondAck = ack(foldDecision(partial, retry.events), second.sessionId);
  expect(secondAck.rejection).toBeNull();
  expect(
    [...firstAck.events, ...secondAck.events].flatMap((e) =>
      Predicate.isTagged(e, "WorkerInputDelivered") ? [[e.id, e.sessionId]] : []
    )
  ).toEqual([
    [id, first.sessionId],
    [id, second.sessionId],
  ]);
  expect(foldDecision(partial, secondAck.events).messages.has(id)).toBe(false);
});
