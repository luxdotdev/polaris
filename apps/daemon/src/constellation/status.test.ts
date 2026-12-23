import { expect, test } from "bun:test";
import {
  Attempt,
  Constellation,
  DomainEvent,
  EventEnvelope,
  MessageTarget,
  Sequence,
  TaskDefinition,
  TaskId,
  Turn,
  ConstellationNotification,
  ConstellationQuestion,
  NotificationItem,
  OpenQuestion,
  ReviewAction,
  SessionId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Struct } from "effect";
import {
  A,
  AT,
  C,
  CID,
  LEAD,
  apply,
  claimed,
  ctx,
  dispatched,
  draft,
  foldDecision,
  report,
} from "../engine/constellation.testing.ts";
import { reviewFeedback } from "./composition/feedback.ts";
import { graphData } from "./data.ts";
import { assignment } from "../harness/constellation/testing.ts";
import { workerBrief } from "../harness/constellation/worker.ts";
import { stampKey } from "../store/constellation.ts";
import { graphResult } from "./service.ts";
import { digestPrompt, notificationLine } from "./delivery/format.ts";
import { watchQuestion } from "./delivery/watch.ts";
import { statusOutline, statusSince } from "./status.ts";
import { newTurn } from "./delivery/turns.ts";
import { session } from "./delivery/testing.ts";
import type { SessionRecord } from "../store/model.ts";

test("status keeps only the latest rejected Claim with three indented feedback lines", () => {
  const record = claimed();

  const old = Attempt.make(
    Struct.assign(draft(A, "old"), {
      state: "rejected" as const,
      claim: report("branch", "old-head"),
      rejectionReason: "Old feedback",
    })
  );

  const latest = Attempt.make(
    Struct.assign(draft(A, "latest"), {
      state: "rejected" as const,
      claim: report("branch", "latest-head"),
      rejectionReason: "one\r\ntwo\u2028three\nfour\nfive",
    })
  );

  const graph = Constellation.make(
    Struct.assign(record.graph, { attempts: [old, latest, draft(A, "current")] })
  );

  const text = statusOutline({ ...record, graph });

  expect(text).toContain("Claim latest-head");
  expect(text).toContain("  Review feedback:\n    > one\n    > two\n    > three\n    …");
  expect(text).not.toContain("old-head");
  expect(text).not.toContain("four");
});

test("proposal details are available in status, digest and structured JSON", () => {
  const record = claimed();

  const proposed = TaskDefinition.make({
    id: TaskId.make("cleanup\u0085archive"),
    title: "Cleanup\nRetain active entries",
    brief: "Remove stale entries\rRetain active ones",
    deps: [A],
    area: ["apps/daemon/src/constellation/**", "notes\narchive.md"],
    criteria: ["No stale entries", "Active entries retained\u2028Report the count"],
    group: "Maintenance\nArchive",
    kind: "task",
  });

  const proposalId = "proposal-1";

  const enriched = {
    ...record,
    proposals: new Map([[proposalId, { by: draft().id, task: proposed }]]),
    stamps: new Map([[stampKey("proposal", proposalId), "2026-10-01T00:00:00.000Z"]]),
  };

  const n = ConstellationNotification.make({
    id: "note",
    queuedAt: record.graph.updatedAt,
    item: NotificationItem.cases.Proposal.make({ attemptId: draft().id, proposalId }),
  });

  const outline = statusOutline(enriched);
  const digest = notificationLine(enriched, n);

  for (const text of [outline, digest]) {
    expect(text).toContain("Remove stale entries");
    expect(text).toContain("Retain active ones");
    expect(text).toContain('Dependencies: "A"');
    expect(text).toContain("apps/daemon/src/constellation/**");
    expect(text).toContain("Active entries retained");
  }

  const rows = outline.split("\n");

  for (const line of [
    'Proposal proposal-1 · "cleanup\\u0085archive" · by a1: "Cleanup\\nRetain active entries"',
    '  Kind: task · parent: none · group: "Maintenance\\nArchive"',
    '  Area: "apps/daemon/src/constellation/**", "notes\\narchive.md"',
    '    "Active entries retained\\u2028Report the count"',
  ])
    expect(rows).toContain(line);
  expect(outline).toContain("  Brief:\n    > Remove stale entries\n    > Retain active ones\n");

  const result = graphResult(enriched, null, true);
  expect(result.proposals[0]?.task).toEqual(proposed);
  expect(result.proposals[0]?.at).toBe("2026-10-01T00:00:00.000Z");
  expect(JSON.stringify(result)).toContain(JSON.stringify(proposed));

  const sentBack = ConstellationNotification.make({
    id: n.id,
    queuedAt: n.queuedAt,
    item: NotificationItem.cases.Settled.make({ attemptId: draft().id, state: "rejected" }),
  });

  expect(notificationLine(enriched, sentBack)).toBe("A: sent back.");
});

test("status keeps a pending message inside its transit row", () => {
  const record = dispatched();
  const attempt = record.graph.attempts[0]!;

  const pending = apply(
    record,
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Worker.make({ attemptId: attempt.id }),
      text: "Use the new feed\r\nKeep the old fixture\u0085Compare the counts",
    }),
    ctx({ binding: { kind: "session", sessionId: LEAD } })
  );

  const [id] = pending.messages.keys();
  const text = statusOutline(pending);

  expect(text).toContain(`\nMessage ${id} · conversation · in transit:\n`);
  expect(text).toContain("\n> Use the new feed\n> Keep the old fixture\n> Compare the counts\n");
  expect(text).toContain("\nReady: none\n");
});

test("status separates a working Attempt from a Turn in flight and names a failed settle's kind", () => {
  const record = dispatched();
  const attempt = record.graph.attempts[0]!;
  const worker = session(attempt.sessionId);

  const withTurns = (turns: ReadonlyArray<Turn>): SessionRecord => ({
    session: worker,
    titleLocked: false,
    turns,
    pending: new Map(),
    subagents: new Map(),
  });

  const sessions = (turns: ReadonlyArray<Turn>) => new Map([[attempt.sessionId, withTurns(turns)]]);

  expect(statusOutline(record, sessions([]))).toContain("  Worker: starting\n");
  const brief = newTurn(worker, "Build", attempt.startedAt, `${attempt.id}:start`);

  const ended = Turn.make(
    Struct.assign(brief, {
      status: "completed" as const,
      endedAt: "2026-10-01T01:00:00.000Z",
    })
  );

  expect(statusOutline(record, sessions([ended]))).toContain(
    "  Worker: idle · last Turn completed at 2026-10-01T01:00:00.000Z\n"
  );
  expect(statusOutline(record, sessions([brief]))).toContain("  Worker: Turn running\n");

  const failed = Constellation.make(
    Struct.assign(record.graph, {
      attempts: [
        Attempt.make(
          Struct.assign(attempt, {
            state: "failed" as const,
            failureKind: "capacity" as const,
            settleReason: "Selected model is at capacity.",
          })
        ),
      ],
    })
  );

  expect(statusOutline({ ...record, graph: failed })).toContain(
    '  capacity-blocked (reset time unknown): "Selected model is at capacity." · not redispatched automatically'
  );
});

test("status since a revision lists only later graph events, one line each, then where things stand", () => {
  const record = claimed();
  const attempt = record.graph.attempts[0]!;

  const events = [
    DomainEvent.cases.ConstellationStateChanged.make({
      constellationId: record.graph.id,
      revision: 1,
      state: "running",
    }),
    DomainEvent.cases.AttemptClaimed.make({
      constellationId: record.graph.id,
      revision: 5,
      attemptId: attempt.id,
      attemptRevision: attempt.revision,
      claim: report(),
    }),
    DomainEvent.cases.TaskProposed.make({
      constellationId: record.graph.id,
      revision: 6,
      by: attempt.id,
      proposalId: "proposal-1",
      task: TaskDefinition.make({
        id: TaskId.make("cleanup"),
        title: "Cleanup\nRetain active entries",
        brief: "Clean up old entries",
        kind: "task",
      }),
    }),
    DomainEvent.cases.LeadHandoverCancelled.make({
      constellationId: record.graph.id,
      revision: 7,
      requestId: "handover-1",
      reason: "Keep the current Lead\u2028Wait for the next Turn",
    }),
  ].map(
    (event, i) =>
      new EventEnvelope({
        sequence: Sequence.make(i + 1),
        occurredAt: `2026-10-01T00:0${i}:00.000Z`,
        commandId: null,
        event,
      })
  );

  const text = statusSince(record, events, 4);
  expect(text).toContain("changes since revision 4: 3");
  expect(text.split("\n").slice(1, 4)).toEqual([
    '5 · 2026-10-01T00:01:00.000Z · A: claimed head · "Implemented the task.".',
    '6 · 2026-10-01T00:02:00.000Z · A proposed "cleanup" · "Cleanup\\nRetain active entries".',
    '7 · 2026-10-01T00:03:00.000Z · Handover cancelled: "Keep the current Lead\\u2028Wait for the next Turn".',
  ]);
  expect(text).not.toContain("Constellation running.");
  expect(text).toContain("In review: A");
  expect(statusSince(record, events, 99)).toContain("Nothing changed.");
});

test("a historical proposal decline uses the Lead at the event, not the successor", () => {
  const record = claimed();
  const successor = SessionId.make("successor");
  const reason = "Use the compact layout";

  const events = [
    DomainEvent.cases.ProposalDeclined.make({
      constellationId: CID,
      revision: record.graph.revision + 1,
      proposalId: "layout",
      reason,
    }),
    DomainEvent.cases.LeadChanged.make({
      constellationId: CID,
      revision: record.graph.revision + 2,
      from: record.graph.leadSessionId,
      to: successor,
      summary: "",
    }),
  ];

  const current = foldDecision(record, events);

  const envelopes = events.map(
    (event, index) =>
      new EventEnvelope({
        event,
        sequence: Sequence.make(index + 1),
        occurredAt: AT,
        commandId: null,
      })
  );

  const status = (allowed: SessionId) =>
    statusSince(current, envelopes, record.graph.revision, undefined, undefined, {
      workerText: (source) => source === allowed,
    });

  expect(status(successor)).toContain("Proposal declined:");
  expect(status(successor)).not.toContain(reason);
  expect(status(record.graph.leadSessionId)).toContain(reason);
});

test("incremental status attributes each verdict on an amended Claim to its original Inspector", () => {
  const record = claimed();
  const attempt = record.graph.attempts[0]!;
  const first = SessionId.make("inspector-one");
  const second = SessionId.make("inspector-two");

  const events = [first, second].flatMap((sessionId, index) => {
    const revision = record.graph.revision + index * 2 + 1;

    const fields = {
      constellationId: CID,
      attemptId: attempt.id,
      inspectionId: String(index),

      at: AT,
    };

    return [
      DomainEvent.cases.InspectionStarted.make({
        ...fields,
        head: "head",
        accept: false,
        sessionId,
        revision,
        attemptRevision: revision,
      }),
      DomainEvent.cases.InspectionRecorded.make({
        ...fields,
        verdict: "approve",
        route: "lead",
        reason: `Routine assessment ${index}`,
        revision: revision + 1,
        attemptRevision: revision + 1,
      }),
    ];
  });

  const current = foldDecision(record, events);

  const envelopes = events.map(
    (event, index) =>
      new EventEnvelope({
        event,

        sequence: Sequence.make(index + 1),
        occurredAt: AT,
        commandId: null,
      })
  );

  const status = statusSince(current, envelopes, record.graph.revision, undefined, undefined, {
    workerText: (source) => source === second,
  });

  expect(status).not.toContain("Routine assessment 0");
  expect(status).toContain("Routine assessment 1");
  expect(
    statusOutline(current, undefined, undefined, { workerText: (source) => source === first })
  ).not.toContain("Routine assessment 1");
});

test("a send-back names the user when the user sent it, in status, the Lead update and the next brief", () => {
  const reason = "Use the existing release script.\nKeep the DMG name.";

  const cases = [
    [{ kind: "user" as const }, " by the user", "Review feedback from the user:"],
    [{ kind: "session" as const, sessionId: LEAD }, "", "Review feedback:"],
  ] as const;

  for (const [binding, by, heading] of cases) {
    const record = claimed();
    const attempt = record.graph.attempts[0]!;
    const retry = draft(A, "a2", SessionId.make("worker-2"));

    const sent = apply(
      record,
      C.Review.make({
        constellationId: CID,
        attemptId: attempt.id,
        revision: attempt.revision,
        action: ReviewAction.cases.SendBack.make({
          reason,
          worker: WorkerPlacement.cases.Existing.make({ sessionId: retry.sessionId }),
        }),
      }),
      ctx({ binding, attempts: [retry] })
    );

    expect(statusOutline(sent)).toContain(`  Sent back attempt a1${by} · Claim head`);

    const sendBackLines = digestPrompt(sent)
      .split("\n")
      .filter((line) => line.startsWith("A: sent back"));

    expect(sendBackLines).toEqual(
      binding.kind === "user"
        ? ["A: sent back by the user: Use the existing release script. Keep the DMG name."]
        : []
    );
    const retried = sent.graph.attempts.at(-1)!;

    expect(
      workerBrief({ ...assignment(), attempt: retried, ...reviewFeedback(sent.graph, retried) })
    ).toContain(`\n\n${heading}\n${reason}\n\n`);
  }
});

test("a Lead update quotes a worker question with the id answer needs", () => {
  const record = claimed();

  const n = ConstellationNotification.make({
    id: "q",
    queuedAt: record.graph.updatedAt,
    item: NotificationItem.cases.Question.make({
      attemptId: record.graph.attempts[0]!.id,
      question: new ConstellationQuestion({
        id: "q-dmg",
        to: "lead",
        text: "Sign with the team identity?",
        blocking: true,
      }),
    }),
  });

  expect(notificationLine(record, n)).toBe(
    "A asks lead (questionId q-dmg, blocking): Sign with the team identity?"
  );
});

test("a legacy question id with adjacent spaces is shown so it can be copied exactly (ENG-1376)", () => {
  const record = dispatched();

  const open = new OpenQuestion({
    attemptId: record.graph.attempts[0]!.id,
    question: new ConstellationQuestion({
      id: "which  base",
      to: "user",
      text: "Which base?",
      blocking: false,
    }),
    askedAt: record.graph.updatedAt,
  });

  const asked = {
    ...record,
    graph: new Constellation({ ...graphData(record.graph), openQuestions: [open] }),
  };

  expect(statusOutline(asked)).toContain('Question "which  base" · A');
  expect(watchQuestion(asked, open)).toContain('questionId "which  base")');
});

test("an open question's row names its Task, not the opaque Attempt id answer can't take (ENG-1235)", () => {
  const record = dispatched();

  const asked = {
    ...record,
    graph: new Constellation({
      ...graphData(record.graph),
      openQuestions: [
        new OpenQuestion({
          attemptId: record.graph.attempts[0]!.id,
          question: new ConstellationQuestion({
            id: "base",
            to: "lead",
            text: "Which base?\nIs the release branch ready?",
            blocking: false,
          }),
          askedAt: record.graph.updatedAt,
        }),
      ],
    }),
  };

  expect(statusOutline(asked)).toContain(
    'Question base · A · to lead: "Which base?\\nIs the release branch ready?"'
  );
});
