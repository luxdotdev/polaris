/**
 * The thread gallery's constellation transcripts (development builds only): a Lead whose Turns
 * Polaris started for digests, one steered into a running Turn, and a worker opened by its brief.
 */
import {
  Attempt,
  AttemptCause,
  AttemptId,
  HostId,
  Constellation,
  ConstellationDigest,
  ConstellationNotification,
  NotificationItem,
  Revision,
  Task,
  SessionId,
  StallAudit,
  TaskId,
  type Turn,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { paperConstellation } from "../constellation/output/paper.testing.ts";
import { ledgerFrom } from "../constellation/useConstellation.ts";
import { STEERED_DIGEST_OPENING } from "./constellationCards.ts";
import { sessionId, turn } from "./daemon.testing.ts";
import type { GivenConstellation } from "./useTranscriptCards.ts";
import type { GalleryData } from "./worstCase.testing.ts";

const START = Date.parse("2026-12-15T11:30:00.000Z");

const iso = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

const timed = (index: number, minutes: number, fields: Partial<Turn>) =>
  turn(index, { startedAt: iso(minutes), endedAt: iso(minutes + 1), ...fields });

const reply = (id: string, text: string) => TurnItem.cases.AssistantMessage.make({ id, text });

const notification = (id: string, item: NotificationItem, minutes: number) =>
  new ConstellationNotification({ id, item, queuedAt: iso(minutes) });

const attemptId = (id: string) => AttemptId.make(id);

const NOTES = {
  claimed: notification(
    "g1",
    NotificationItem.cases.Settled.make({ attemptId: attemptId("C3-a1"), state: "review" }),
    0
  ),
  blocked: notification(
    "g2",
    NotificationItem.cases.Blocked.make({
      taskId: TaskId.make("D3"),
      attemptId: attemptId("D3-a1"),
      on: [TaskId.make("A3")],
      reason: "Needs the host list contract from A3",
    }),
    0
  ),
  failed: notification(
    "g3",
    NotificationItem.cases.Settled.make({
      attemptId: attemptId("B3-a0"),
      state: "failed",
      failureKind: "capacity",
      resetsAt: iso(150),
    }),
    0
  ),
  approved: notification(
    "g4",
    NotificationItem.cases.Approved.make({ attemptId: attemptId("B3-a2") }),
    20
  ),
};

const STALLED = new StallAudit({
  key: "gallery",
  working: [TaskId.make("A3")],
  gates: [],
  lead: true,
});

const digest = (
  turnId: string,
  minutes: number,
  items: ReadonlyArray<ConstellationNotification>,
  steered = false,
  audit: StallAudit | null = null
) =>
  new ConstellationDigest({
    turnId: TurnId.make(turnId),
    leadSessionId: SessionId.make("lead"),
    revision: Revision.make(10),
    at: iso(minutes),
    items,
    steered,
    audit,
  });

export const leadData = (): GalleryData => ({
  session: { title: "Hosts in Settings", model: "claude-opus-5-5", state: "idle" },
  workspaceName: "polaris",
  live: [],
  turns: [
    {
      turn: timed(0, 0, { prompt: "Hand C3 to me when it's ready" }),
      items: [
        TurnItem.cases.UserMessage.make({
          id: "s1",
          text: `${STEERED_DIGEST_OPENING}\n\nB3: approved by you.`,
          startedAt: iso(1),
        }),
        reply("b", "Merging B3's head, then C3 is yours."),
      ],
    },
    {
      turn: timed(1, 20, { prompt: "Polaris digest: 3 updates" }),
      items: [reply("a", "C3 checks out. D3 waits on A3; B3 resumes after the reset.")],
    },
  ],
});

const MOTION_BRIEF =
  "Add the Motion row to Settings: System, Reduced and Full, as the Desktop App's Appearance page has it. Reduced cuts the rise and the chrome animations; keep the choice per device.";

/** A3's worker runs this thread: its Attempt on the gallery's session, after A2 was accepted. */
const withWorker = (source: ReturnType<typeof paperConstellation>) => {
  const c = source.constellation;

  const attempt = (id: string, taskId: string, state: Attempt["state"], branch: string) =>
    new Attempt({
      id: attemptId(id),
      taskId: TaskId.make(taskId),
      revision: 1,
      cause: AttemptCause.cases.Initial.make({}),
      by: SessionId.make("lead"),
      sessionId: taskId === "A3" ? sessionId : SessionId.make(`${taskId}-worker`),
      hostId: HostId.make("vega-studio"),
      worktree: `/w/${taskId}`,
      branch,
      base: "46cb1becafd5",
      state,
      claimedAt: null,
      approvedByUserAt: null,
      handedUpAt: null,
      handedUpReason: null,
      nudgedAt: null,
      startedAt: iso(-5),
    });

  const a3 = c.tasks.find((t) => t.id === "A3");

  const tasks = c.tasks.map((t) =>
    t !== a3
      ? t
      : new Task({
          id: t.id,
          title: t.title,
          kind: t.kind,
          brief: MOTION_BRIEF,
          deps: t.deps,
          area: ["apps/mobile/src/settings/motion"],
          criteria: [],
          suggested: t.suggested,
          group: t.group,
          parent: t.parent,
          revision: 0,
          canceled: false,
        })
  );

  const attempts = [
    ...c.attempts.filter((a) => a.taskId !== "A3"),
    attempt("A2-a1", "A2", "accepted", "polaris/hosts/A2-task"),
    attempt("A3-a1", "A3", "working", "polaris/hosts/A3-task"),
  ];

  const constellation = new Constellation({
    id: c.id,
    workspaceId: c.workspaceId,
    hostId: c.hostId,
    leadSessionId: c.leadSessionId,
    name: c.name,
    state: c.state,
    revision: c.revision,
    settings: c.settings,
    tasks,
    loops: c.loops,
    attempts,
    pendingNotifications: c.pendingNotifications,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  });

  return { constellation, projections: source.projections };
};

export const workerData = (): GalleryData => ({
  session: { title: "A3 · Motion row", model: "claude-opus-5-5", state: "idle" },
  workspaceName: "polaris",
  live: [],
  turns: [
    {
      turn: timed(0, 0, { prompt: "Polaris assignment\n\nTask: A3 · Motion row" }),
      items: [reply("a", "Reading the brief and the Hosts feed contract.")],
    },
  ],
});

export const leadCards = (): GivenConstellation => {
  const source = paperConstellation(START + 30 * 60_000);

  const digests = [
    digest("t-0", 1, [NOTES.approved], true),
    digest("t-1", 20, [NOTES.claimed, NOTES.blocked, NOTES.failed], false, STALLED),
  ];

  return {
    source,
    ledger: ledgerFrom({ digests, constellation: source.constellation, proposals: [] }),
    as: { role: "lead" },
  };
};

export const workerCards = (): GivenConstellation => {
  const source = withWorker(paperConstellation(START + 30 * 60_000));

  return {
    source,
    ledger: ledgerFrom({ digests: [], constellation: source.constellation, proposals: [] }),
    as: { role: "worker", sessionId, leadTitle: "Hosts in Settings" },
  };
};
