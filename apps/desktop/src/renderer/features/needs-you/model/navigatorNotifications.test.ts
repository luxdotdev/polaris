import { teammateHostItems } from "../../../../main/sharing/teammateFeed.ts";
import { emptyNotificationState, planNotifications } from "../../../../main/notifications/plan.ts";
import { expect, test } from "bun:test";
import {
  ConstellationId,
  ConstellationSummary,
  DomainEvent,
  HostId,
  SessionId,
  SessionStreamItem,
  TurnId,
} from "@polaris/protocol";
import { at, envelope, turnWith, workspaceId } from "../../../store/fixtures.testing.ts";
import {
  applyEnvelope,
  applyHostItems,
  emptyHostModel,
  modelFromSnapshot,
} from "../../../store/hostModel.ts";
import { host, hostModel, request, sessionWith } from "./inbox.testing.ts";
import { buildInbox } from "./inbox.ts";
import { toSummary, turnsOf } from "./summary.ts";
import {
  emptyTurnState,
  planTurnNotifications,
  SETTLE_MS,
} from "../../../../main/notifications/turnPlan.ts";

const lead = SessionId.make("lead");

const navigator = SessionId.make("navigator");

const graph = ConstellationId.make("launch");

const hosts = [host("local", "Studio")];

const released = DomainEvent.cases.NavigatorReleased.make({
  constellationId: graph,
  revision: 5,
  sessionId: navigator,
  reason: "completed",
});

const snapshot = (state: "working" | "needs-you", navigatorEnabled = true) => {
  const model = hostModel([
    {
      session: sessionWith(lead, {
        state,
        currentUserTurn: { turnId: TurnId.make("internal"), number: 1, startedAt: at },
      }),
      pending: state === "needs-you" ? [request("question", lead, at, "question")] : [],
    },
  ]);

  return modelFromSnapshot({
    sequence: model.sequence,
    workspaces: [...model.workspaces.values()],
    worktrees: [],
    sessions: [...model.sessions.values()],
    constellations: [
      new ConstellationSummary({
        id: graph,
        workspaceId,
        hostId: HostId.make("h"),
        leadSessionId: lead,
        navigatorSessionId: navigator,
        navigatorEnabled,
        name: "Launch",
        state: "running",
        createdAt: at,
      }),
    ],
  });
};

const summary = (model: ReturnType<typeof snapshot>) => {
  const models = { local: model };
  const inbox = buildInbox({ hosts, models, now: Date.parse(at), answeredHere: new Set() });

  return toSummary({ inbox, focused: null, turns: turnsOf({ hosts, models, views: {} }) });
};

test("the Desktop badge and notification summary hide the Lead's question but not an Approval", () => {
  const attached = snapshot("needs-you");

  const approval = DomainEvent.cases.ApprovalRequested.make({
    request: request("approval", lead, at),
  });

  const pending = applyEnvelope(attached, envelope(2, approval));
  const detached = applyEnvelope(attached, envelope(2, released));

  expect(attached.sessions.get(lead)?.session.state).toBe("needs-you");
  expect(summary(attached).count).toBe(0);
  expect(summary(attached).sessions).toEqual([]);
  expect(summary(pending).sessions[0]?.requests.map((r) => r.requestId)).toEqual(["approval"]);
  expect(summary(detached).sessions[0]?.requests.map((r) => r.requestId)).toEqual(["question"]);
  expect(summary(snapshot("needs-you", false)).count).toBe(1);
});

const finish = (model: ReturnType<typeof snapshot>, sequence: number, id: string) => {
  const turn = turnWith({
    sessionId: lead,
    id: TurnId.make(id),
    status: "completed",
    userTurnNumber: id === "internal" ? 1 : 2,
    replyPreview: id,
  });

  return applyEnvelope(
    applyEnvelope(model, envelope(sequence, DomainEvent.cases.TurnEnded.make({ turn }))),
    envelope(
      sequence + 1,
      DomainEvent.cases.SessionStateChanged.make({ sessionId: lead, state: "idle", reason: null })
    )
  );
};

test("a navigated Lead's ended Turn never banners, even if released during the settle; its next Turn does", () => {
  const boot = (model: ReturnType<typeof snapshot>) =>
    planTurnNotifications({
      state: emptyTurnState,
      summary: summary(model),
      windowFocused: false,
      now: 0,
    });

  const attached = snapshot("working");
  const detached = applyEnvelope(finish(attached, 2, "internal"), envelope(4, released));

  const settles = (start: ReturnType<typeof boot>, model: ReturnType<typeof snapshot>) => {
    const input = { summary: summary(model), windowFocused: false };
    const step = planTurnNotifications({ ...input, state: start.state, now: 1 });

    return planTurnNotifications({ ...input, state: step.state, now: SETTLE_MS + 1 }).show;
  };

  expect(settles(boot(attached), detached)).toEqual([]);
  const plain = snapshot("working", false);

  expect(settles(boot(plain), finish(plain, 2, "internal")).map((notice) => notice.body)).toEqual([
    "internal",
  ]);

  const turn = turnWith({
    sessionId: lead,
    id: TurnId.make("next"),
    status: "working",
    userTurnNumber: 2,
  });

  const next = applyEnvelope(
    applyEnvelope(detached, envelope(5, DomainEvent.cases.TurnStarted.make({ turn, actor: null }))),
    envelope(
      6,
      DomainEvent.cases.SessionStateChanged.make({
        sessionId: lead,
        state: "working",
        reason: null,
      })
    )
  );

  expect(settles(boot(next), finish(next, 7, "next")).map((notice) => notice.body)).toEqual([
    "next",
  ]);
});

test("a shared Lead's live question cannot banner to a Teammate while Approvals still do", () => {
  const banners = (quietLead: boolean) => {
    const shared = teammateHostItems();
    const session = sessionWith(lead, { state: "working" });

    const snapshot = SessionStreamItem.cases.Snapshot.make({
      sequence: envelope(1, released).sequence,
      session,
      turns: [],
      pendingApprovals: [],
      quietLead,
    });

    const model = applyHostItems(emptyHostModel, shared.fold(snapshot));

    const add = (id: string, kind: "question" | "command", sequence: number) =>
      shared.fold(
        SessionStreamItem.cases.Event.make({
          envelope: envelope(
            sequence,
            DomainEvent.cases.ApprovalRequested.make({ request: request(id, lead, at, kind) })
          ),
        })
      );

    const questions = applyHostItems(model, add("q", "question", 2));

    const notify = (model: ReturnType<typeof applyHostItems>) =>
      planNotifications({
        state: emptyNotificationState,
        summary: summary(model),
        windowFocused: false,
      }).show.map(({ request, reply, actions }) => [request.requestId, reply, actions]);

    return [notify(questions), notify(applyHostItems(questions, add("a", "command", 3)))];
  };

  expect(banners(true)).toEqual([[], [["a", false, true]]]);
  expect(banners(false)[0]).toEqual([["q", true, false]]);
});

test("live Share attention changes close a question banner and release restores it", () => {
  const shared = teammateHostItems();
  const q = request("q", lead, at, "question");

  const model = applyHostItems(
    emptyHostModel,
    shared.fold(
      SessionStreamItem.cases.Snapshot.make({
        sequence: envelope(1, released).sequence,
        session: sessionWith(lead, { state: "needs-you" }),
        turns: [],
        pendingApprovals: [q],
        quietLead: false,
      })
    )
  );

  const update = (model: ReturnType<typeof applyHostItems>, sequence: number, quietLead: boolean) =>
    applyHostItems(
      model,
      shared.fold(
        SessionStreamItem.cases.SessionAttention.make({
          sequence: envelope(sequence, released).sequence,
          sessionId: lead,
          quietLead,
        })
      )
    );

  const notify = (model: ReturnType<typeof applyHostItems>, state = emptyNotificationState) =>
    planNotifications({ state, summary: summary(model), windowFocused: false });

  const before = notify(model);
  const attached = update(model, 2, true);
  const quiet = notify(attached, before.state);

  expect(before.show.map((notice) => notice.request.requestId)).toEqual([q.id]);
  expect(quiet.show).toEqual([]);
  expect(quiet.close).toEqual(before.show.map((notice) => notice.key));
  expect(attached.sessions.get(lead)?.session.state).toBe("needs-you");
  expect(
    notify(update(attached, 3, false), quiet.state).show.map((notice) => notice.request.requestId)
  ).toEqual([q.id]);
});
