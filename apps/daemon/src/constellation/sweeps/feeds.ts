/**
 * The Daemon's session RPCs (`subscribeHost`, `subscribeSession`, `session.turns`) as an agent
 * caller is served them while paired Sweeps run (V-421): the same `pairingVisibility` rule as
 * the history tools. The user's own Clients are never filtered.
 */
import {
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  type SessionId,
  SessionSummary,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Struct } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { sessionOf } from "../../store/eventStreams.ts";
import type { Actor } from "../../transport/actor.ts";
import {
  type TranscriptHold,
  transcriptHold,
  withoutWords,
  wordlessSetup,
  wordlessTasks,
} from "./transcripts.ts";
import {
  type PairingVisibility,
  pairingVisibility,
  SEES_EVERYTHING,
  unidentifiedVisibility,
} from "./visibility.ts";

export type FeedReader = Actor;

type FeedModel = Pick<ReadModel, "constellations" | "sessions">;

/**
 * What `reader` may see in `model`, for one subscription: recomputed only when the Constellations
 * change (the map is replaced on every change), so each feed item costs a reference compare.
 */
export const feedVisibility = (reader: FeedReader): ((model: FeedModel) => PairingVisibility) => {
  if (reader.kind === "user") return () => SEES_EVERYTHING;

  let seen: FeedModel["constellations"] | undefined;
  let cached = SEES_EVERYTHING;

  return (model) => {
    if (model.constellations !== seen) {
      seen = model.constellations;
      cached =
        reader.kind === "agentSession"
          ? pairingVisibility(model, reader.sessionId)
          : unidentifiedVisibility(model);
    }

    return cached;
  };
};

/** `feedVisibility` with whose Turns `reader` may not read (V-403); the user reads them all. */
export const feedAccess = (reader: FeedReader) => {
  const visibilityOf = feedVisibility(reader);

  return (model: FeedModel) => {
    const visibility = visibilityOf(model);

    const holds: TranscriptHold =
      reader.kind === "user"
        ? () => null
        : transcriptHold(
            model,
            visibility,
            reader.kind === "agentSession" ? reader.sessionId : null
          );

    return { visibility, holds };
  };
};

const WORKSPACE_EVENTS = new Set(["WorkspaceRegistered", "WorkspaceUpdated", "WorkspaceRemoved"]);

const visibleEvent = (
  item: Extract<HostStreamItem, { _tag: "Event" }>,
  visibility: PairingVisibility
) => {
  const { event } = item.envelope;

  if (WORKSPACE_EVENTS.has(event._tag)) return true;
  const owner = sessionOf(event);

  return (
    owner !== null &&
    !visibility.hidesSession(owner) &&
    (item.approvalSessionId === undefined || !visibility.hidesSession(item.approvalSessionId))
  );
};

/** What a held session's events may say on the Host feed: its state, none of its words. */
const STATE_EVENTS = new Set<DomainEvent["_tag"]>([
  "SessionCreated",
  "SessionStateChanged",
  "SessionPinned",
  "SessionSeenChanged",
  "SessionResumeAtResetChanged",
  "SessionPermissionModeChanged",
  "SessionModelChanged",
  "SessionSetupChanged",
  "SessionBackgroundTasksChanged",
  "InterruptRequested",
  "InterruptUnconfirmed",
]);

const wordless = (event: DomainEvent, reviews: string): DomainEvent => {
  if (Predicate.isTagged(event, "SessionCreated"))
    return DomainEvent.cases.SessionCreated.make({ session: withoutWords(event.session, reviews) });

  // A failure's reason is the Harness's own text, which can quote the Turn.
  if (Predicate.isTagged(event, "SessionStateChanged"))
    return DomainEvent.cases.SessionStateChanged.make({ ...event, reason: null });

  if (Predicate.isTagged(event, "SessionSetupChanged"))
    return DomainEvent.cases.SessionSetupChanged.make({
      ...event,
      setup: wordlessSetup(event.setup),
    });

  return Predicate.isTagged(event, "SessionBackgroundTasksChanged")
    ? DomainEvent.cases.SessionBackgroundTasksChanged.make({
        ...event,
        tasks: wordlessTasks(event.tasks),
      })
    : event;
};

/** A Host feed item for an agent that is no pair: a held session keeps its state only (V-403). */
export const stateOnlyHostItem = (
  item: HostStreamItem,
  holds: TranscriptHold
): HostStreamItem | null => {
  if (Predicate.isTagged(item, "Snapshot"))
    return item.sessions.every((row) => holds(row.session.id) === null)
      ? item
      : HostStreamItem.cases.Snapshot.make({
          ...item,
          sessions: item.sessions.map((row) => {
            const reviews = holds(row.session.id);

            return reviews === null
              ? row
              : new SessionSummary(
                  Struct.assign(row, {
                    session: withoutWords(row.session, reviews),
                    pendingApprovals: [],
                    lastTurnPreview: null,
                    subagents: [],
                  })
                );
          }),
        });

  if (!Predicate.isTagged(item, "Event")) return item;
  const { event } = item.envelope;
  const owner = sessionOf(event);

  const reviews = owner === null ? null : holds(owner);

  if (reviews === null) return item;

  if (!STATE_EVENTS.has(event._tag)) return null;

  return HostStreamItem.cases.Event.make({
    ...item,
    envelope: new EventEnvelope(Struct.assign(item.envelope, { event: wordless(event, reviews) })),
  });
};

/**
 * A Host feed item for a confined reader, or null to leave it out: its own sessions' rows and
 * events and the Workspaces only. Host-level records (Constellations, worktrees, leases, Review
 * Checkouts, Schedules) can name another pair's session or work, so a confined reader gets none.
 */
export const confinedHostItem = (
  item: HostStreamItem,
  { visibility, holds }: { readonly visibility: PairingVisibility; readonly holds: TranscriptHold }
): HostStreamItem | null => {
  if (visibility.sides.length === 0) return stateOnlyHostItem(item, holds);

  return Match.valueTags(item, {
    Snapshot: (snapshot) =>
      HostStreamItem.cases.Snapshot.make({
        sequence: snapshot.sequence,
        workspaces: snapshot.workspaces,
        worktrees: [],
        sessions: snapshot.sessions.filter((row) => !visibility.hidesSession(row.session.id)),
        reviewCheckouts: [],
        constellations: [],
        resources: [],
        resourceLeases: [],
        schedules: [],
      }),
    Event: (event) => (visibleEvent(event, visibility) ? event : null),
    SessionAttention: () => null,
    Synchronized: (synchronized) => synchronized,
  });
};

/**
 * Which sessions' records (a usage bucket's `sessionId`, say) `reader` is shown; null shows all.
 * Without the read model an agent reader is shown none (fail closed).
 */
export const shownSessions = (
  reader: FeedReader,
  models: Effect.Effect<FeedModel> | null
): Effect.Effect<((sessionId: SessionId) => boolean) | null> => {
  if (reader.kind === "user") return Effect.succeed(null);

  if (models === null) return Effect.succeed(() => false);
  const visibility = feedVisibility(reader);

  return Effect.map(models, (model) => {
    const seen = visibility(model);

    return seen.sides.length === 0 ? null : (sessionId) => !seen.hidesSession(sessionId);
  });
};
