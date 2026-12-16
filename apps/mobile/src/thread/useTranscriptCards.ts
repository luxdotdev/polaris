/**
 * The transcript's Polaris-authored cards for one session: a Lead's digest cards, a worker's
 * Brief. The session's Constellation is the Output pane's subject, followed on its owning Host,
 * unless the screen already holds it (`given`: the Lead's constellation screen, a gallery).
 */
import { useMemo } from "react";
import type { ConstellationSource } from "../constellation/model.ts";
import type { SessionWorker } from "@polaris/protocol";
import { type HostFeed, outputSubject } from "../constellation/output/subject.ts";
import { useFollowedHosts } from "../home/feed/useFollowedHosts.ts";
import { type DigestLedger, useConstellation } from "../constellation/useConstellation.ts";
import { useHost } from "../runtime/hosts.tsx";
import {
  type CardsRole,
  NO_CARDS,
  type TranscriptCards,
  transcriptCards,
} from "./constellationCards.ts";

/** A Constellation the screen already follows, and whose transcript this is. */
export interface GivenConstellation {
  readonly source: ConstellationSource;
  readonly ledger: DigestLedger;
  readonly as: CardsRole;
}

interface Steer {
  readonly key: string;
  readonly turnId: string;
  readonly text: string;
}

export const useTranscriptCards = (
  hostId: string,
  sessionId: string,
  turns: ReadonlyArray<{ readonly id: string; readonly startedAt: string }>,
  steers: ReadonlyArray<Steer>,
  given: GivenConstellation | undefined,
  /** The thread's own worker mark: workers are left out of their Host's feed. */
  worker: SessionWorker | null
): TranscriptCards => {
  const hosts = useFollowedHosts();

  const feeds = useMemo<ReadonlyArray<HostFeed>>(
    () => hosts.map((h) => ({ hostId: h.connection.hostId, feed: h.followed.state })),
    [hosts]
  );

  const subject = useMemo(
    () => (given === undefined ? outputSubject(feeds, hostId, sessionId, worker) : null),
    [given, feeds, hostId, sessionId, worker]
  );

  const owner = useHost(subject?.hostId ?? hostId);
  const follows = subject !== null;
  const feed = useConstellation(follows ? owner : null, subject?.constellationId ?? "");

  const role = useMemo((): CardsRole | null => {
    if (subject === null) return null;

    if (subject.viewer.role === "lead") return { role: "lead" };

    // A Navigator's own chat has no cards (Desktop: NavigatorIntent).
    return subject.viewer.role === "worker"
      ? { role: "worker", sessionId, leadTitle: subject.leadTitle ?? "the lead" }
      : null;
  }, [subject, sessionId]);

  return useMemo(() => {
    if (given !== undefined)
      return transcriptCards(given.source, given.ledger, given.as, turns, steers);

    return !follows || feed.kind !== "live" || role === null
      ? NO_CARDS
      : transcriptCards(feed.source, feed.ledger, role, turns, steers);
  }, [given, follows, feed, role, turns, steers]);
};
