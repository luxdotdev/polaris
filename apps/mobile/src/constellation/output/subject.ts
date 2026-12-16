/**
 * Which Constellation an agent session's Output shows, as whom, and on which Host: the newest one
 * it leads or navigates, else the one it works for (`AgentSession.worker`), found on whichever
 * followed Host lists it. Pure; `useOutputSubject` reads it.
 */
import type { ConstellationState, SessionWorker } from "@polaris/protocol";
import type { ConstellationListing, HostFeedState } from "../../home/feed/fold.ts";
import type { Viewer } from "./model.ts";

export interface OutputSubject {
  /** The Host that owns the graph: its subscription, verdicts and the Lead's thread. */
  readonly hostId: string;
  readonly constellationId: string;
  readonly viewer: Viewer;
  /** The Lead's title, for "led by {lead}"; null when it isn't listed here. */
  readonly leadTitle: string | null;
  readonly leadSessionId: string;
}

type Feed = Pick<HostFeedState, "sessions" | "constellations">;

/** One followed Host's feed, by the app's id for that Host. */
export interface HostFeed {
  readonly hostId: string;
  readonly feed: Feed;
}

const titleOf = (feed: Feed, sessionId: string): string | null =>
  feed.sessions.get(sessionId)?.session.title ?? null;

const LIVE: ReadonlySet<ConstellationState> = new Set(["planning", "running", "paused"]);

/** Desktop's default (model/leading.ts): the newest live one, else the newest completed one. */
export const shownLed = (all: ReadonlyArray<ConstellationListing>): ConstellationListing | null => {
  const open = all
    .filter((c) => c.state !== "archived")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return open.find((c) => LIVE.has(c.state)) ?? open[0] ?? null;
};

/** A Lead's or Navigator's own Constellation; archived ones have no Output tab. */
const ledBy = ({ hostId, feed }: HostFeed, sessionId: string): OutputSubject | null => {
  const listings = [...feed.constellations.values()];
  const leads = shownLed(listings.filter((c) => c.leadSessionId === sessionId));
  const navigates = shownLed(listings.filter((c) => c.navigatorSessionId === sessionId));
  const c = leads ?? navigates;

  if (c === null) return null;

  return {
    hostId,
    constellationId: c.id,
    viewer: { role: leads === null ? "navigator" : "lead", sessionId, taskId: null },
    leadTitle: titleOf(feed, c.leadSessionId),
    leadSessionId: c.leadSessionId,
  };
};

/**
 * The session's subject. `threadHostId` runs the session; a worker's graph may live on another
 * Host, so its listing is looked up on the thread's Host first, then every other followed one.
 * `worker` is the session's mark when the feed doesn't list it (workers are left out).
 */
export const outputSubject = (
  feeds: ReadonlyArray<HostFeed>,
  threadHostId: string,
  sessionId: string,
  worker?: SessionWorker | null
): OutputSubject | null => {
  const own = feeds.find((f) => f.hostId === threadHostId);

  if (own === undefined) return null;

  const mark =
    worker === undefined ? (own.feed.sessions.get(sessionId)?.session.worker ?? null) : worker;

  const led = ledBy(own, sessionId);

  if (led !== null || mark === null || mark.role === "inspector") return led;

  const owner =
    [own, ...feeds.filter((f) => f !== own)].find((f) =>
      f.feed.constellations.has(mark.constellationId)
    ) ?? own;

  const listing = owner.feed.constellations.get(mark.constellationId);

  return {
    hostId: owner.hostId,
    constellationId: mark.constellationId,
    viewer: { role: "worker", sessionId, taskId: null },
    leadTitle: listing === undefined ? null : titleOf(owner.feed, listing.leadSessionId),
    leadSessionId: listing?.leadSessionId ?? "",
  };
};

/** A worker mark read for one session; another session's mark is never used. */
export interface ReadMark {
  readonly key: string;
  readonly worker: SessionWorker | null;
}

export const sessionKey = (hostId: string, sessionId: string) => `${hostId}\u0000${sessionId}`;

/** The mark read for this session, or null while it is still being read. */
export const markFor = (read: ReadMark | null, key: string): SessionWorker | null =>
  read !== null && read.key === key ? read.worker : null;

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

/** Binds a Host to a session opener, so every open from a tab row lands on the subject's Host. */
export const openOnHost = (
  hostId: string,
  open: ((hostId: string, sessionId: string) => void) | null
): ((sessionId: string) => void) | null =>
  open === null ? null : (sessionId) => open(hostId, sessionId);
