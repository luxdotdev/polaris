import { describe, expect, test } from "bun:test";
import {
  ApprovalDecision,
  Aside,
  AsideAnswerer,
  AsideEntry,
  AsideEntryId,
  AsideId,
  ConstellationId,
  DomainEvent,
  RequestId,
  Sequence,
  SessionId,
  SessionStreamItem,
  Subagent,
  SubagentDetail,
  SubagentId,
  TurnDetail,
  TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import {
  at,
  event,
  request,
  session,
  sessionId,
  snapshot,
  suggested,
  turn,
} from "./daemon.testing.ts";
import { applySessionItem, latestSecretOutcome, type SessionFold } from "./fold.ts";

const helper = (id: string, status: Subagent["status"] = "working") =>
  new Subagent({
    id: SubagentId.make(id),
    sessionId,
    turnId: turn(0).id,
    parentItemId: null,
    title: `Helper ${id}`,
    agent: "Explore",
    model: null,
    status,
    startedAt: at,
    endedAt: status === "working" ? null : at,
  });

const fold = (...items: ReadonlyArray<SessionStreamItem>): SessionFold | null =>
  items.reduce<SessionFold | null>(applySessionItem, null);

describe("subagents", () => {
  test("a snapshot keeps every Turn's Subagents, in order", () => {
    const opened = SessionStreamItem.cases.Snapshot.make({
      sequence: Sequence.make(1),
      session: session({ turnCount: 2 }),
      turns: [0, 1].map(
        (index) =>
          new TurnDetail({
            turn: turn(index),
            items: [],
            subagents: [new SubagentDetail({ subagent: helper(`a${index}`), items: [] })],
          })
      ),
      pendingApprovals: [],
    });

    expect(fold(opened)?.subagents.map((s) => String(s.id))).toEqual(["a0", "a1"]);
  });

  test("a Subagent ending is updated in its place, not added again", () => {
    const state = fold(
      snapshot([{ turn: turn(0, { status: "working" }) }]),
      event(2, DomainEvent.cases.SubagentStarted.make({ subagent: helper("a") })),
      event(3, DomainEvent.cases.SubagentStarted.make({ subagent: helper("b") })),
      event(4, DomainEvent.cases.SubagentEnded.make({ subagent: helper("a", "completed") }))
    );

    expect(state?.subagents.map((s) => `${s.id} ${s.status}`)).toEqual([
      "a completed",
      "b working",
    ]);
  });
});

describe("the Suggested Reply", () => {
  const offered = (sequence: number, index: number) =>
    event(
      sequence,
      DomainEvent.cases.SessionReplySuggested.make({ sessionId, reply: suggested(index) })
    );

  test("an event for the latest Turn is kept, and one for an older Turn is ignored", () => {
    const opened = snapshot([{ turn: turn(0) }, { turn: turn(1) }]);

    expect(fold(opened, offered(2, 1))?.session.suggestedReply).toEqual(suggested(1));
    expect(fold(opened, offered(2, 0))?.session.suggestedReply ?? null).toBeNull();
  });

  test("a newer Turn clears it", () => {
    const next = turn(1, { status: "working", endedAt: null });

    const state = fold(
      snapshot([{ turn: turn(0) }], { suggestedReply: suggested(0) }),
      event(2, DomainEvent.cases.TurnStarted.make({ turn: next }))
    );

    expect(state?.session.suggestedReply).toBeNull();
  });
});

describe("requests displayed in a parent thread", () => {
  const parent = request({ kind: "secret", title: "Parent's secret" });
  const child = request({ sessionId: SessionId.make("child"), title: "Child's command" });

  test("a child request with the same id replaces only the child's previous request", () => {
    const updated = request({ sessionId: child.sessionId, title: "Child's updated command" });

    const state = fold(
      snapshot([], {}, [parent]),
      event(2, DomainEvent.cases.ApprovalRequested.make({ request: child })),
      event(3, DomainEvent.cases.ApprovalRequested.make({ request: updated }))
    );

    expect(state?.pendingApprovals).toEqual([parent, updated]);
  });

  test.each([
    [
      "resolution",
      DomainEvent.cases.ApprovalResolved.make({
        sessionId: child.sessionId,
        requestId: child.id,
        decision: ApprovalDecision.cases.Deny.make({ reason: null }),
        resolvedBy: "iPhone",
      }),
    ],
    [
      "withdrawal",
      DomainEvent.cases.ApprovalWithdrawn.make({
        sessionId: child.sessionId,
        requestId: child.id,
        withdrawnBy: "daemon",
        reason: "Turn ended",
      }),
    ],
  ] as const)("a child's %s leaves the parent's secret open", (_, ending) => {
    const state = fold(snapshot([], {}, [parent, child]), event(2, ending));

    expect(state?.pendingApprovals).toEqual([parent]);
    expect(state?.secretOutcomes).toEqual([]);
  });
});

type ToolOutput = Extract<TurnItem, { readonly _tag: "ToolCall" }>["output"];

describe("a Secret Request's outcome", () => {
  const secret = request({ kind: "secret", title: "Tailscale auth key", detail: "To join" });
  const asked = snapshot([{ turn: turn(1, { status: "working" }) }], {}, [secret]);

  const resolved = (decision: ApprovalDecision) =>
    event(
      2,
      DomainEvent.cases.ApprovalResolved.make({
        sessionId,
        requestId: secret.id,
        decision,
        resolvedBy: "iPhone",
      })
    );

  const withdrawn = event(
    2,
    DomainEvent.cases.ApprovalWithdrawn.make({
      sessionId,
      requestId: secret.id,
      withdrawnBy: "daemon",
      reason: "timed out",
    })
  );

  test.each([
    ["provided", resolved(ApprovalDecision.cases.Provided.make({})), "saved"],
    ["declined", resolved(ApprovalDecision.cases.Deny.make({ reason: null })), "declined"],
    ["withdrawn", withdrawn, "ended"],
  ] as const)("%s reads %p while its Turn is the latest", (_, ending, outcome) => {
    const state = fold(asked, ending);

    expect(state?.pendingApprovals).toEqual([]);
    expect(state === null ? null : latestSecretOutcome(state)?.outcome).toBe(outcome);
  });

  test("goes once the next Turn starts, and a permission's answer never makes one", () => {
    const next = event(3, DomainEvent.cases.TurnStarted.make({ turn: turn(2) }));
    const later = fold(asked, withdrawn, next);
    expect(later === null ? "none" : latestSecretOutcome(later)).toBeNull();

    const permission = request({ id: RequestId.make("r-2") });

    const answered = fold(
      snapshot([{ turn: turn(1, { status: "working" }) }], {}, [permission]),
      event(
        2,
        DomainEvent.cases.ApprovalResolved.make({
          sessionId,
          requestId: permission.id,
          decision: ApprovalDecision.cases.Deny.make({ reason: null }),
          resolvedBy: "iPhone",
        })
      )
    );

    expect(answered?.secretOutcomes).toEqual([]);
  });

  const call = (output: ToolOutput, status: "running" | "completed" = "completed") =>
    TurnItem.cases.ToolCall.make({
      id: "c-1",
      name: "mcp__polaris__request_secret",
      input: { label: "Tailscale auth key", reason: "To join" },
      output,
      status,
    });

  test.each([
    ["Saved. The secret is in /tmp/s, readable by your commands for 24 hours.", "saved"],
    [[{ type: "text", text: "The user declined.\nCarry on without it." }], "declined"],
    [
      { content: [{ type: "text", text: "No answer in 10 minutes; the request was withdrawn." }] },
      "ended",
    ],
  ] as const)("after a reload, its call's reply %# still says how it ended", (output, outcome) => {
    const reloaded = fold(snapshot([{ turn: turn(1), items: [call(output)] }]));
    const shown = reloaded === null ? null : latestSecretOutcome(reloaded);

    expect([shown?.request.title, shown?.outcome]).toEqual(["Tailscale auth key", outcome]);
  });

  test("a call still waiting on the user says nothing yet", () => {
    const waiting = fold(snapshot([{ turn: turn(1), items: [call(null, "running")] }]));

    expect(waiting === null ? "none" : latestSecretOutcome(waiting)).toBeNull();
  });
});

describe("the user Turn", () => {
  const opened = () =>
    snapshot([{ turn: turn(0) }], {
      currentUserTurn: { turnId: turn(0).id, number: 1, startedAt: at },
    });

  test("moves on when a Turn starts while the thread is open, as the header shows it", () => {
    const state = fold(
      opened(),
      event(2, DomainEvent.cases.TurnStarted.make({ turn: turn(1, { status: "working" }) }))
    );

    expect(state?.session.currentUserTurn?.number).toBe(2);
  });

  test.each(["empty thread", "numbered snapshot"])(
    "numbered live Subagent reports keep the user Turn from %s",
    (opening) => {
      const report = TurnTrigger.cases.SubagentsReported.make({
        reports: [{ sessionId: SessionId.make("s-neon"), name: "neon", turnId: TurnId.make("tn") }],
      });

      const turns = [
        turn(0, { userTurnNumber: 1 }),
        turn(1, { userTurnNumber: 1, trigger: report }),
        turn(2, { userTurnNumber: 2 }),
      ];

      const starts = turns.map((turn, index) =>
        event(index + 2, DomainEvent.cases.TurnStarted.make({ turn }))
      );

      const first = turns[0]!;

      const initial =
        opening === "empty thread"
          ? snapshot([])
          : snapshot([{ turn: first }], {
              turnCount: 1,
              currentUserTurn: { turnId: first.id, number: 1, startedAt: first.startedAt },
            });

      const from = opening === "empty thread" ? 0 : 1;

      const current = starts.map(
        (_, index) => fold(initial, ...starts.slice(from, index + 1))?.session.currentUserTurn
      );

      expect(current.map((turn) => [turn?.number, turn?.turnId])).toEqual([
        [1, turns[0]!.id],
        [1, turns[0]!.id],
        [2, turns[2]!.id],
      ]);
    }
  );

  test("moves on when Polaris starts a Turn for a Constellation, as the Daemon counts it", () => {
    const trigger = TurnTrigger.cases.WatchTurn.make({
      constellationId: ConstellationId.make("c1"),
      leadTurnIds: [],
      sinceRevision: 0,
    });

    const state = fold(
      opened(),
      event(
        2,
        DomainEvent.cases.TurnStarted.make({ turn: turn(1, { status: "working", trigger }) })
      )
    );

    expect(state?.session.currentUserTurn?.number).toBe(2);
  });

  test("stays on the user's Turn when the Harness starts one, or the same Turn starts again", () => {
    const harnessStarted = turn(1, { status: "working", idleCompaction: true });
    const again = event(3, DomainEvent.cases.TurnStarted.make({ turn: turn(2) }));

    const state = fold(
      opened(),
      event(2, DomainEvent.cases.TurnStarted.make({ turn: harnessStarted })),
      again,
      again
    );

    expect(state?.session.currentUserTurn?.number).toBe(2);
  });
});

describe("asides", () => {
  const answering = new Aside({
    id: AsideId.make("a-1"),
    sessionId,
    openedAt: at,
    clearedAt: null,
    entries: [
      new AsideEntry({
        id: AsideEntryId.make("e-1"),
        question: "why?",
        answer: "",
        answeredBy: new AsideAnswerer({ harness: "claude", model: null }),
        status: "answering",
        error: null,
        askedAt: at,
        endedAt: null,
      }),
    ],
  });

  const delta = (offset: number, text: string) =>
    SessionStreamItem.cases.AsideDelta.make({
      asideId: answering.id,
      entryId: AsideEntryId.make("e-1"),
      offset,
      text,
    });

  const opened = SessionStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(1),
    session: session(),
    turns: [],
    pendingApprovals: [],
    asides: [answering],
  });

  const answerOf = (state: SessionFold | null) => state?.asides[0]?.entries[0]?.answer;

  test("after a reconnect's Snapshot, the text so far streams on", () =>
    expect(answerOf(fold(opened, delta(0, "Because "), delta(8, "the cache.")))).toBe(
      "Because the cache."
    ));

  test("a resume without a Snapshot resends the text so far at 0: it replaces, never doubles", () =>
    expect(
      answerOf(
        fold(opened, delta(0, "Because the "), delta(0, "Because the ca"), delta(14, "che."))
      )
    ).toBe("Because the cache."));

  test("a delta past the end of the answer is dropped", () =>
    expect(answerOf(fold(opened, delta(0, "Bec"), delta(10, "lost")))).toBe("Bec"));

  test("a resubscribe drops the live text it held: the text so far arrives once, not doubled", () => {
    const reopened = SessionStreamItem.cases.Snapshot.make({
      ...opened,
      sequence: Sequence.make(2),
    });

    expect(
      answerOf(
        fold(opened, delta(0, "Because "), reopened, delta(0, "Because the "), delta(12, "cache."))
      )
    ).toBe("Because the cache.");
  });

  test("a delta for an entry the feed doesn't hold is ignored", () => {
    const stray = SessionStreamItem.cases.AsideDelta.make({
      asideId: answering.id,
      entryId: AsideEntryId.make("e-unknown"),
      offset: 0,
      text: "stray",
    });

    const state = fold(opened, stray);

    expect(state?.asides[0]?.entries.map((entry) => entry.answer)).toEqual([""]);
  });

  test("the ending event's text replaces the deltas, and a late delta adds nothing", () => {
    const answered = event(
      2,
      DomainEvent.cases.AsideAnswered.make({
        sessionId,
        asideId: answering.id,
        entryId: AsideEntryId.make("e-1"),
        answer: "Because the cache was cold.",
        endedAt: at,
      })
    );

    expect(answerOf(fold(opened, delta(0, "Becau"), answered, delta(5, "se")))).toBe(
      "Because the cache was cold."
    );
  });
});
