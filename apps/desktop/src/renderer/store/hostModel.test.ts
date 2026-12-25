import { describe, expect, test } from "bun:test";
import {
  ApprovalDecision,
  ApprovalRequest,
  ConstellationId,
  DomainEvent,
  HostStreamItem,
  ReviewCheckout,
  ReviewCheckoutId,
  ReviewSubject,
  SessionId,
  SessionSummary,
  sessionNeedsYou,
  SuggestedReply,
  Turn,
  TurnId,
  TurnTrigger,
  Worktree,
  WorktreeId,
  WorkspaceId,
} from "@polaris/protocol";
import { applyHostItems, emptyHostModel, sessionsOf, visibleWorkspaces } from "./hostModel.ts";
import {
  approval,
  envelope,
  seq,
  session,
  sessionId,
  turn,
  turnWith,
  workspace,
} from "./fixtures.testing.ts";
import { hostModel } from "../routes/fixtures.testing.ts";
import { cachedModel, toCached } from "./store.ts";

const E = DomainEvent.cases;

const H = HostStreamItem.cases;

/** A Host that announced Unseen (ADR 0140). */
const UNSEEN = ["session.unseen"] as const;

const AT = "2026-12-08T10:00:00.000Z";

const event = (sequence: number, e: DomainEvent) =>
  H.Event.make({ envelope: envelope(sequence, e) });

const snapshot = H.Snapshot.make({
  sequence: seq(3),
  workspaces: [workspace],
  worktrees: [],
  sessions: [
    new SessionSummary({ session, pendingApprovals: [], lastTurnPreview: null, subagents: [] }),
  ],
});

/** What the renderer really receives: values after structured clone. */
const cloned = <A>(value: A): A => structuredClone(value);

const reviewCheckout = (state: ReviewCheckout["state"]) =>
  new ReviewCheckout({
    id: ReviewCheckoutId.make("rc1"),
    workspaceId: workspace.id,
    subject: ReviewSubject.cases.SessionTurns.make({
      sessionId,
      firstTurnId: null,
      lastTurnId: null,
    }),
    path: "/repo/.review/session-1",
    state,
    blocked: null,
    head: null,
    mergeBase: null,
    latestHead: "",
    latestBase: "",
    reviewedHead: null,
    reviewedMergeBase: null,
    openedAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  });

describe("host model", () => {
  test("a hidden Polaris Subagent's live Approval puts its parent in Needs You", () => {
    const child = SessionId.make("child");

    const request = ApprovalRequest.make({
      id: approval.id,
      turnId: approval.turnId,
      openedAt: approval.openedAt,
      title: "Check fixtures?",
      options: [],
      detail: null,
      sessionId: child,
      kind: "question",
      subagent: { sessionId: child, name: "fixtures" },
    });

    const opened = applyHostItems(
      emptyHostModel,
      cloned([
        snapshot,
        H.Event.make({
          envelope: envelope(4, E.ApprovalRequested.make({ request })),
          approvalSessionId: sessionId,
        }),
      ])
    );

    const parent = opened.sessions.get(sessionId)!;

    expect([...opened.sessions.keys()]).toEqual([sessionId]);
    expect(parent.pendingApprovals).toEqual([request]);
    expect(sessionNeedsYou({ ...parent, quietLead: true })).toBe(true);

    const closed = applyHostItems(
      opened,
      cloned([
        H.Event.make({
          envelope: envelope(
            5,
            E.ApprovalResolved.make({
              sessionId: child,
              requestId: request.id,
              resolvedBy: "Phone",
              decision: ApprovalDecision.cases.Answer.make({ text: "Continue" }),
            })
          ),
          approvalSessionId: sessionId,
        }),
      ])
    );

    const answered = closed.sessions.get(sessionId)!;

    expect(answered.pendingApprovals).toEqual([]);
    expect(answered.resolved?.[0]?.request.sessionId).toBe(child);
  });

  test("Review Checkouts arrive in the Snapshot and follow their events", () => {
    const withCheckout = H.Snapshot.make({
      ...snapshot,
      reviewCheckouts: [reviewCheckout("fetching")],
    });

    const opened = applyHostItems(emptyHostModel, cloned([withCheckout]));

    expect(opened.reviewCheckouts.get("rc1")?.state).toBe("fetching");

    const ready = applyHostItems(
      opened,
      cloned([event(4, E.ReviewCheckoutChanged.make({ checkout: reviewCheckout("ready") }))])
    );

    expect(ready.reviewCheckouts.get("rc1")?.state).toBe("ready");

    const removed = applyHostItems(
      ready,
      cloned([
        event(
          5,
          E.ReviewCheckoutRemoved.make({
            checkoutId: ReviewCheckoutId.make("rc1"),
            workspaceId: workspace.id,
          })
        ),
      ])
    );

    expect(removed.reviewCheckouts.size).toBe(0);
  });

  test("Unseen follows a Turn ending and clears when seen, without reordering the list", () => {
    const endedAt = "2026-12-08T10:00:00.000Z";

    const unseen = applyHostItems(
      emptyHostModel,
      cloned([
        snapshot,
        event(4, E.TurnEnded.make({ turn: turnWith({ status: "completed", endedAt }) })),
      ]),
      UNSEEN
    );

    const entry = unseen.sessions.get(sessionId)!;

    expect(entry.unseenSince).toBe(endedAt);

    const seen = applyHostItems(
      unseen,
      cloned([event(5, E.SessionSeenChanged.make({ sessionId, unseenSince: null }))]),
      UNSEEN
    );

    expect(seen.sessions.get(sessionId)?.unseenSince).toBeNull();
    expect(seen.sessions.get(sessionId)?.session.updatedAt).toBe(entry.session.updatedAt);
  });

  test("on a Host without session.unseen a Turn ending never makes a session Unseen", () => {
    const model = applyHostItems(
      emptyHostModel,
      cloned([
        snapshot,
        event(4, E.TurnEnded.make({ turn: turnWith({ status: "completed", endedAt: AT }) })),
      ]),
      []
    );

    // An older Daemon can't take MarkSessionSeen, so nothing could clear it.
    expect(model.sessions.get(sessionId)?.unseenSince).toBeNull();
  });

  test("an idle compaction's Turn leaves Unseen as it was", () => {
    const fields = { id: TurnId.make("t-compact"), index: 1, idleCompaction: true };

    const compaction = (from: ReadonlyArray<HostStreamItem>) =>
      applyHostItems(
        emptyHostModel,
        cloned([
          ...from,
          event(6, E.TurnStarted.make({ turn: turnWith(fields) })),
          event(7, E.TurnEnded.make({ turn: turnWith({ ...fields, status: "completed" }) })),
        ]),
        UNSEEN
      ).sessions.get(sessionId)?.unseenSince;

    const ended = event(
      4,
      E.TurnEnded.make({ turn: turnWith({ status: "completed", endedAt: AT }) })
    );

    const seen = event(5, E.SessionSeenChanged.make({ sessionId, unseenSince: null }));

    expect(compaction([snapshot, ended])).toBe(AT);
    expect(compaction([snapshot, ended, seen])).toBeNull();
  });

  test("a Snapshot carries Unseen from the Daemon", () => {
    const since = "2026-12-08T09:00:00.000Z";

    const model = applyHostItems(
      emptyHostModel,
      cloned([
        H.Snapshot.make({
          ...snapshot,
          sessions: [
            new SessionSummary({
              session,
              pendingApprovals: [],
              lastTurnPreview: null,
              subagents: [],
              unseenSince: since,
            }),
          ],
        }),
      ])
    );

    expect(model.sessions.get(sessionId)?.unseenSince).toBe(since);
  });

  test("a Snapshot resets the model; Synchronized marks it live", () => {
    const before = {
      ...hostModel([{ id: "gone", sessions: [{ id: "gone", state: "idle" }] }]),
      synchronized: true,
    };

    const reset = applyHostItems(before, cloned([snapshot]));

    expect(reset.synchronized).toBe(false);
    const model = applyHostItems(reset, cloned([H.Synchronized.make({ sequence: seq(3) })]));

    expect(model.sequence).toBe(seq(3));
    expect(model.synchronized).toBe(true);
    expect(visibleWorkspaces(model).map((w) => w.name)).toEqual(["proof"]);
    expect([...model.sessions.values()].map((e) => e.session.title)).toEqual(["Proof session"]);
  });

  test("events fold as the Daemon folds them", () => {
    const model = applyHostItems(
      emptyHostModel,
      cloned([
        snapshot,
        event(4, E.SessionStateChanged.make({ sessionId, state: "working", reason: null })),
        event(5, E.TurnStarted.make({ turn })),
        event(6, E.ApprovalRequested.make({ request: approval })),
        event(7, E.SessionRenamed.make({ sessionId, title: "Renamed" })),
      ])
    );

    const entry = model.sessions.get(sessionId);

    expect(model.sequence).toBe(seq(7));
    expect(entry?.session.state).toBe("working");
    expect(entry?.session.turnCount).toBe(1);
    expect(entry?.session.title).toBe("Renamed");
    expect(entry?.lastTurnPreview).toBe("count to three");
    expect(entry?.pendingApprovals.map((r) => r.id)).toEqual([approval.id]);

    const resolved = applyHostItems(
      model,
      cloned([
        event(
          8,
          E.ApprovalWithdrawn.make({
            sessionId,
            requestId: approval.id,
            withdrawnBy: "harness",
            reason: "turn ended",
          })
        ),
        event(9, E.SessionStateChanged.make({ sessionId, state: "failed", reason: "boom" })),
      ])
    );

    expect(resolved.sessions.get(sessionId)?.pendingApprovals).toEqual([]);
    expect(resolved.sessions.get(sessionId)?.session.lastError).toBe("boom");
  });

  test("a Turn the Harness started keeps the user's Turn: its id, start and prompt", () => {
    const continued = new Turn({
      sessionId: turn.sessionId,
      attachments: [],
      model: null,
      effort: null,
      status: "working",
      checkpointBefore: null,
      checkpointAfter: null,
      endedAt: null,
      id: TurnId.make("t-continued"),
      index: 1,
      prompt: "[Background task continuation]",
      trigger: TurnTrigger.cases.BackgroundTasksReported.make({
        tasks: [{ id: "bg1", kind: "command" }],
      }),
      startedAt: "2026-10-19T09:30:00.000Z",
    });

    const model = applyHostItems(
      emptyHostModel,
      cloned([
        snapshot,
        event(4, E.TurnStarted.make({ turn })),
        event(5, E.TurnStarted.make({ turn: continued })),
      ])
    );

    const entry = model.sessions.get(sessionId);

    expect(entry?.lastTurnId).toBe(TurnId.make("t-continued"));
    expect(entry?.userTurn).toEqual({
      id: turn.id,
      startedAt: turn.startedAt,
      prompt: "count to three",
    });
  });

  test("a Constellation digest opens a user Turn, but preserves the last user prompt", () => {
    const authored = turnWith({
      id: TurnId.make("t-polaris"),
      index: 1,
      prompt: "A1 claimed",
      trigger: TurnTrigger.cases.ConstellationDigest.make({
        constellationId: ConstellationId.make("c1"),
      }),
      startedAt: "2026-10-19T09:40:00.000Z",
    });

    const model = applyHostItems(
      emptyHostModel,
      cloned([
        snapshot,
        event(4, E.TurnStarted.make({ turn })),
        event(5, E.TurnStarted.make({ turn: authored })),
      ])
    );

    const entry = model.sessions.get(sessionId);

    expect(entry?.userTurn).toEqual({
      id: authored.id,
      startedAt: authored.startedAt,
      prompt: "count to three",
    });
    expect(entry?.lastTurnPreview).toBe("count to three");
  });

  test.each([1, 2])(
    "a live Subagent report stamped %i keeps the user Turn between prompts",
    (stamp) => {
      const opening = turnWith({ userTurnNumber: 1 });

      const report = turnWith({
        id: TurnId.make("t-report"),
        index: 1,
        userTurnNumber: stamp,
        prompt: "neon reported: the parser is split",
        trigger: TurnTrigger.cases.SubagentsReported.make({
          reports: [
            { sessionId: SessionId.make("s-neon"), name: "neon", turnId: TurnId.make("tn") },
          ],
        }),
      });

      const next = turnWith({ id: TurnId.make("t-next"), index: 2, userTurnNumber: 2 });

      const starts = [opening, report, next].map((turn, i) =>
        event(4 + i, E.TurnStarted.make({ turn }))
      );

      const entries = starts.map((_, i) =>
        applyHostItems(emptyHostModel, cloned([snapshot, ...starts.slice(0, i + 1)])).sessions.get(
          sessionId
        )
      );

      expect(
        entries.map((entry) => [entry?.session.currentUserTurn?.number, entry?.userTurn?.id])
      ).toEqual([
        [1, opening.id],
        [1, opening.id],
        [2, next.id],
      ]);
      expect(entries[1]?.lastTurnId).toBe(report.id);
    }
  );

  test("idle compaction's Turn leaves the session's last prompt, user Turn and reply as they were", () => {
    const answered = turnWith({
      status: "completed",
      replyPreview: "Parser split",
      userTurnNumber: 1,
    });

    const fields = {
      id: TurnId.make("t-compact"),
      index: 1,
      prompt: "/compact",
      idleCompaction: true,
      userTurnNumber: 1,
      startedAt: "2026-10-19T10:30:00.000Z",
    };

    const model = applyHostItems(
      emptyHostModel,
      cloned([
        snapshot,
        event(4, E.TurnStarted.make({ turn })),
        event(5, E.TurnEnded.make({ turn: answered })),
        event(6, E.TurnStarted.make({ turn: turnWith(fields) })),
        event(7, E.TurnEnded.make({ turn: turnWith({ ...fields, status: "completed" }) })),
      ])
    );

    const entry = model.sessions.get(sessionId);

    expect(entry?.lastTurnPreview).toBe("count to three");
    expect(entry?.userTurn?.id).toBe(turn.id);
    expect(entry?.session.lastReplyPreview).toBe("Parser split");
    expect(entry?.session.turnCount).toBe(2);
  });

  test("the Daemon's user Turn and reply preview reach the session (`session.user-turns`)", () => {
    const opened = { userTurnNumber: 1 };

    const continued = {
      id: TurnId.make("t-continued"),
      index: 1,
      trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
      userTurnNumber: 1,
      startedAt: "2026-10-19T09:30:00.000Z",
    };

    const next = turnWith({
      id: TurnId.make("t-next"),
      index: 2,
      userTurnNumber: 2,
      startedAt: "2026-10-19T09:40:00.000Z",
    });

    const sessionAfter = (...events: ReadonlyArray<DomainEvent>) =>
      applyHostItems(
        emptyHostModel,
        cloned([snapshot, ...events.map((e, i) => event(4 + i, e))])
      ).sessions.get(sessionId)?.session;

    const throughContinuation = [
      E.TurnStarted.make({ turn: turnWith(opened) }),
      E.TurnEnded.make({ turn: turnWith({ ...opened, status: "completed", replyPreview: "A" }) }),
      E.TurnStarted.make({ turn: turnWith(continued) }),
      E.TurnEnded.make({
        turn: turnWith({ ...continued, status: "completed", replyPreview: "B" }),
      }),
    ];

    expect(sessionAfter(...throughContinuation)).toMatchObject({
      currentUserTurn: { turnId: turn.id, number: 1, startedAt: turn.startedAt },
      lastReplyPreview: "B",
    });
    expect(sessionAfter(...throughContinuation, E.TurnStarted.make({ turn: next }))).toMatchObject({
      currentUserTurn: { turnId: next.id, number: 2, startedAt: next.startedAt },
      lastReplyPreview: "B",
    });
  });

  test("a Suggested Reply folds into the session until a newer Turn starts (ENG-885)", () => {
    const reply = SuggestedReply.make({ turnId: turn.id, text: "go with B", source: "polaris" });
    const next = turnWith({ id: TurnId.make("t-next"), index: 1 });

    const sessionAfter = (...events: ReadonlyArray<DomainEvent>) =>
      applyHostItems(
        emptyHostModel,
        cloned([snapshot, ...events.map((e, i) => event(4 + i, e))])
      ).sessions.get(sessionId)?.session;

    const offered = [
      E.TurnStarted.make({ turn }),
      E.TurnEnded.make({ turn: turnWith({ status: "completed" }) }),
      E.SessionReplySuggested.make({ sessionId, reply }),
    ];

    expect(sessionAfter(...offered)?.suggestedReply).toEqual(reply);
    expect(sessionAfter(...offered, E.TurnStarted.make({ turn: next }))?.suggestedReply).toBeNull();
    expect(
      sessionAfter(
        E.TurnStarted.make({ turn }),
        E.TurnStarted.make({ turn: next }),
        E.SessionReplySuggested.make({ sessionId, reply })
      )?.suggestedReply ?? null
    ).toBeNull();
  });

  test("an event at or below the model's sequence is ignored", () => {
    const model = applyHostItems(emptyHostModel, cloned([snapshot]));

    const replayed = applyHostItems(
      model,
      cloned([event(3, E.SessionRenamed.make({ sessionId, title: "stale" }))])
    );

    expect(replayed).toBe(model);
  });

  test("removing a Workspace drops its Worktrees; archived sessions are hidden", () => {
    const worktreeOf = (id: string, workspaceId: WorkspaceId) =>
      new Worktree({
        id: WorktreeId.make(id),
        workspaceId,
        path: `/tmp/${id}`,
        branch: id,
        head: "abc1234",
        createdBySessionId: null,
        isMain: false,
      });

    const model = applyHostItems(
      emptyHostModel,
      cloned([
        H.Snapshot.make({
          ...snapshot,
          worktrees: [
            worktreeOf("ours", workspace.id),
            worktreeOf("theirs", WorkspaceId.make("w2")),
          ],
        }),
        event(4, E.SessionStateChanged.make({ sessionId, state: "archived", reason: null })),
      ])
    );

    expect(sessionsOf(model, workspace.id)).toEqual([]);

    const removed = applyHostItems(
      model,
      cloned([event(5, E.WorkspaceRemoved.make({ workspaceId: workspace.id }))])
    );

    expect(visibleWorkspaces(removed)).toEqual([]);
    expect([...removed.worktrees.keys()]).toEqual(["theirs"]);
    // Removal purges its sessions, archived ones included (docs/adr/0086).
    expect(removed.sessions.has(sessionId)).toBe(false);
  });

  test("the cache holds only synchronized live models and paints them marked as cached", () => {
    const live = applyHostItems(emptyHostModel, cloned([snapshot]));

    expect(toCached("local", live)).toBeNull();

    const synced = applyHostItems(live, [H.Synchronized.make({ sequence: seq(3) })]);
    const cached = toCached("local", synced);

    expect(cached?.sequence).toBe(seq(3));

    const painted = cachedModel(cloned(cached!));

    expect(painted.fromCache).toBe(true);
    expect(painted.synchronized).toBe(false);
    expect(painted.sessions.get(sessionId)?.session.title).toBe("Proof session");
    expect(toCached("local", painted)).toBeNull();
  });
});
