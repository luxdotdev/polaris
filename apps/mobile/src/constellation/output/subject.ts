/**
 * Which Constellation an agent session's Output shows, and as whom: the one it leads or
 * navigates, else the one it works for (`AgentSession.worker`). Pure; `useOutputSubject` reads it.
 */
import type { SessionWorker } from "@polaris/protocol";
import type { HostFeedState } from "../../home/feed/fold.ts";
import type { Viewer } from "./model.ts";

export interface OutputSubject {
  readonly constellationId: string;
  readonly viewer: Viewer;
  /** The Lead's title, for "led by {lead}"; null when it isn't listed here. */
  readonly leadTitle: string | null;
  readonly leadSessionId: string;
}

type Feed = Pick<HostFeedState, "sessions" | "constellations">;

const titleOf = (feed: Feed, sessionId: string): string | null =>
  feed.sessions.get(sessionId)?.session.title ?? null;

/** A Lead's or Navigator's own Constellation; archived ones have no Output tab. */
const ledBy = (feed: Feed, sessionId: string): OutputSubject | null => {
  for (const c of feed.constellations.values()) {
    if (c.state === "archived") continue;

    const role =
      c.leadSessionId === sessionId
        ? "lead"
        : c.navigatorSessionId === sessionId
          ? "navigator"
          : null;

    if (role !== null)
      return {
        constellationId: c.id,
        viewer: { role, sessionId, taskId: null },
        leadTitle: titleOf(feed, c.leadSessionId),
        leadSessionId: c.leadSessionId,
      };
  }

  return null;
};

/**
 * The session's subject. A worker's Task comes from the Constellation's Attempts, so here it is
 * null; `worker` is the session's mark when the feed doesn't list it (workers are left out).
 */
export const outputSubject = (
  feed: Feed,
  sessionId: string,
  worker: SessionWorker | null = feed.sessions.get(sessionId)?.session.worker ?? null
): OutputSubject | null => {
  const led = ledBy(feed, sessionId);

  if (led !== null || worker === null || worker.role === "inspector") return led;
  const listing = feed.constellations.get(worker.constellationId);

  return {
    constellationId: worker.constellationId,
    viewer: { role: "worker", sessionId, taskId: null },
    leadTitle: listing === undefined ? null : titleOf(feed, listing.leadSessionId),
    leadSessionId: listing?.leadSessionId ?? "",
  };
};

/** The worker's own Task: the one its latest Attempt on this session is for. */
export const ownTask = (
  attempts: ReadonlyArray<{
    readonly taskId: string;
    readonly sessionId: string;
    readonly startedAt: string;
  }>,
  sessionId: string
): string | null =>
  attempts
    .filter((a) => a.sessionId === sessionId)
    .reduce<{ readonly taskId: string; readonly startedAt: string } | null>(
      (latest, a) => (latest === null || a.startedAt >= latest.startedAt ? a : latest),
      null
    )?.taskId ?? null;
