/**
 * The session's Output subject from every followed Host's feed. A worker's session is left out of
 * its Host's feed unless it needs you, so its worker mark is read once from its own stream.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import { SessionId, SessionStreamItem } from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { useEffect, useMemo, useState } from "react";
import { useFollowedHosts } from "../../home/feed/useFollowedHosts.ts";
import { useHost, useLiveHost } from "../../runtime/hosts.tsx";
import {
  type HostFeed,
  markFor,
  type OutputSubject,
  outputSubject,
  type ReadMark,
  sessionKey,
} from "./subject.ts";

const workerOf = (client: DaemonClient, sessionId: string) =>
  client
    .subscribeSession({ sessionId: SessionId.make(sessionId), afterSequence: null, turnLimit: 1 })
    .pipe(
      Stream.runHead,
      Effect.map(Option.filter(SessionStreamItem.guards.Snapshot)),
      Effect.map(Option.flatMap((s) => Option.fromNullishOr(s.session.worker))),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null)
    );

export const useOutputSubject = (hostId: string, sessionId: string): OutputSubject | null => {
  const hosts = useFollowedHosts();
  const key = sessionKey(hostId, sessionId);

  const feeds = useMemo<ReadonlyArray<HostFeed>>(
    () => hosts.map((h) => ({ hostId: h.connection.hostId, feed: h.followed.state })),
    [hosts]
  );

  const listed = feeds.find((f) => f.hostId === hostId)?.feed.sessions.has(sessionId) ?? false;
  const live = useLiveHost(useHost(hostId));
  const [read, setRead] = useState<ReadMark | null>(null);

  useEffect(() => {
    if (listed || live === null) return;
    let current = true;

    void Effect.runPromise(workerOf(live.client, sessionId)).then((worker) => {
      if (current) setRead({ key, worker });
    });

    return () => {
      current = false;
    };
  }, [listed, live, sessionId, key]);

  const worker = markFor(read, key);

  return useMemo(
    () => outputSubject(feeds, hostId, sessionId, listed ? undefined : worker),
    [feeds, hostId, sessionId, listed, worker]
  );
};
