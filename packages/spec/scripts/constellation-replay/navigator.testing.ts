/** Shared facts for Navigator trace cases, at the point where the Owner commits them. */
import {
  Constellation,
  ConstellationId,
  ConstellationSettings,
} from "../../../protocol/src/constellation/domain.ts";
import { MessageTarget } from "../../../protocol/src/constellation/commands.ts";
import { Turn } from "../../../protocol/src/domain.ts";
import { DomainEvent } from "../../../protocol/src/events.ts";
import { HostId, SessionId, TurnId, WorkspaceId } from "../../../protocol/src/ids.ts";
import { TurnTrigger } from "../../../protocol/src/turnTrigger.ts";
import type { ConstellationTrace } from "./index.ts";

const E = DomainEvent.cases;

export const host = HostId.make("lead-host");

export const lead = SessionId.make("lead");

export const navigator = SessionId.make("navigator");

export const constellationId = ConstellationId.make("graph");

export const time = "2026-10-01T00:00:00Z";

export const graph = { constellationId, revision: 1 };

export const attached = E.NavigatorAttached.make({ ...graph, sessionId: navigator });

export const started = [
  E.ConstellationStarted.make({
    ...graph,
    constellation: new Constellation({
      id: constellationId,
      workspaceId: WorkspaceId.make("workspace"),
      hostId: host,
      leadSessionId: lead,
      name: "Graph",
      state: "planning",
      revision: 0,
      settings: new ConstellationSettings({ navigator: true }),
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      createdAt: time,
      updatedAt: time,
    }),
  }),
];

export const turn = (
  id: string,
  sessionId: SessionId,
  trigger: TurnTrigger | null = null,
  endedAt: string | null = null,
  overrides: Partial<
    Pick<
      Turn,
      "status" | "finalWatchInterrupted" | "interruptRequestedAt" | "prompt" | "replyPreview"
    >
  > = {}
) =>
  new Turn({
    id: TurnId.make(id),
    sessionId,
    index: 1,
    prompt: "",
    trigger,
    attachments: [],
    model: null,
    effort: null,
    status: endedAt === null ? "working" : "completed",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: time,
    endedAt,
    ...overrides,
  });

export const ceiling = new Date(Date.parse(time) + 30 * 60_000).toISOString();

/** A Watch Turn as it is committed: the Turn begins on the Navigator with the event that records it. */
export const watch = (
  id: string,
  leadTurns: ReadonlyArray<string>,
  begins = true,
  at = ceiling,
  final = false,
  retry?: number
) => {
  const leadTurnIds = leadTurns.map((t) => TurnId.make(t));

  const receipt = {
    ...graph,
    navigatorSessionId: navigator,
    turnId: TurnId.make(id),
    leadTurnIds,
    steered: false,
    at,
  };

  const recorded = E.NavigatorWatched.make(
    retry === undefined ? receipt : { ...receipt, preparedRevision: retry }
  );

  const triggerFields = { constellationId, leadTurnIds, sinceRevision: 1 };

  const trigger = TurnTrigger.cases.WatchTurn.make(
    final ? { ...triggerFields, final } : triggerFields
  );

  return begins
    ? [E.TurnStarted.make({ turn: turn(id, navigator, trigger) }), recorded]
    : [recorded];
};

export const direct = E.OperatorMessageSent.make({
  ...graph,
  id: "direct",
  authority: "conversation",
  target: MessageTarget.cases.Navigator.make({}),
  text: "Check the input format.",
  by: "lead",
});

export const batch = (events: ReadonlyArray<DomainEvent>) => ({ hostId: host, events });

export const trace = (batches: ConstellationTrace["batches"]): ConstellationTrace => ({
  version: 1,
  ownerHostId: host,
  batches,
});
