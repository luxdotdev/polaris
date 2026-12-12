/**
 * The Daemon's session RPCs (`subscribeHost`, `subscribeSession`, `session.turns`) as an agent
 * caller is served them while paired Sweeps run (V-421): the same `pairingVisibility` rule as
 * the history tools. The user's own Clients are never filtered.
 */
import { HostStreamItem, type SessionId } from "@polaris/protocol";
import { Effect, Match } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { sessionOf } from "../../store/eventStreams.ts";
import type { Actor } from "../../transport/actor.ts";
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

/**
 * A Host feed item for a confined reader, or null to leave it out: its own sessions' rows and
 * events and the Workspaces only. Host-level records (Constellations, worktrees, leases, Review
 * Checkouts, Schedules) can name another pair's session or work, so a confined reader gets none.
 */
export const confinedHostItem = (
  item: HostStreamItem,
  visibility: PairingVisibility
): HostStreamItem | null => {
  if (visibility.sides.length === 0) return item;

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
