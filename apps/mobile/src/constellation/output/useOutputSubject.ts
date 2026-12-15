/**
 * The session's Output subject from the Host's followed feed. A worker's session is left out of
 * that feed unless it needs you, so its worker mark is read once from its own stream.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import { SessionId, type SessionWorker, SessionStreamItem } from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { useEffect, useMemo, useState } from "react";
import { useFollowedHosts } from "../../home/feed/useFollowedHosts.ts";
import { useHost, useLiveHost } from "../../runtime/hosts.tsx";
import { type OutputSubject, outputSubject } from "./subject.ts";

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
  const feed = hosts.find((h) => h.connection.hostId === hostId)?.followed.state ?? null;
  const listed = feed?.sessions.has(sessionId) ?? false;
  const live = useLiveHost(useHost(hostId));
  const [worker, setWorker] = useState<SessionWorker | null>(null);

  useEffect(() => {
    if (listed || live === null) return;
    let current = true;

    void Effect.runPromise(workerOf(live.client, sessionId)).then((w) => {
      if (current) setWorker(w);
    });

    return () => {
      current = false;
    };
  }, [listed, live, sessionId]);

  return useMemo(
    () => (feed === null ? null : outputSubject(feed, sessionId, listed ? undefined : worker)),
    [feed, sessionId, listed, worker]
  );
};
