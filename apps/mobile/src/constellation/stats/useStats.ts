/**
 * A constellation's `constellation.stats` over the Host's shared connection, read again when its
 * revision moves. Cost is what the Harnesses reported; the phone keeps no price table.
 */
import { ConstellationId, type ConstellationStats } from "@polaris/protocol";
import type { Outcome } from "@polaris/view-state";
import { Effect } from "effect";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { HostConnection, HostStatus, LiveHost } from "../../runtime/hostConnection.ts";
import { useLiveHost } from "../../runtime/hosts.tsx";
import { useAfter } from "../../runtime/useAfter.ts";
import { shownConnection } from "../feed.ts";
import { STATS_UNAVAILABLE, statsOf, statsStore, type StatsView } from "./statsView.ts";

const noSubscribe = () => () => {};

const NO_STATUS: Pick<HostStatus, "state" | "epoch"> = { state: "offline", epoch: 0 };

const noStatus = () => NO_STATUS;

const failed = (error: string): Outcome<ConstellationStats, string> => ({ ok: false, error });

const useStatus = (connection: HostConnection | null): Pick<HostStatus, "state" | "epoch"> =>
  useSyncExternalStore(
    connection?.subscribe ?? noSubscribe,
    connection === null ? noStatus : connection.status
  );

const readStats = (client: LiveHost["client"], constellationId: string) =>
  Effect.runPromise(
    client["constellation.stats"]({ constellationId: ConstellationId.make(constellationId) }).pipe(
      Effect.map((value): Outcome<ConstellationStats, string> => ({ ok: true, value })),
      Effect.catchTag("ConstellationRejected", (e) =>
        Effect.succeed(failed(e.findings[0]?.message ?? STATS_UNAVAILABLE))
      ),
      Effect.orElseSucceed(() => failed(STATS_UNAVAILABLE))
    )
  );

export const useConstellationStats = (
  connection: HostConnection | null,
  constellationId: string,
  revision: number,
  enabled = true
): StatsView => {
  const live = useLiveHost(connection);
  const status = useStatus(connection);
  const away = useAfter(status.state !== "connected");
  const epoch = live?.epoch ?? status.epoch;
  const [store] = useState(() => statsStore({ constellationId, revision, epoch }));
  const state = useSyncExternalStore(store.subscribe, store.get);

  useEffect(() => {
    if (live === null || !enabled) return;
    const input = { constellationId, revision, epoch: live.epoch };

    if (!store.asking(input)) return;
    const ask = store.open(input);
    let open = true;

    void readStats(live.client, constellationId).then((outcome) => {
      if (open) store.answer(ask, outcome);
    });

    return () => {
      open = false;
    };
  }, [live, enabled, constellationId, revision, store]);

  return statsOf(state, { constellationId, revision, epoch }, shownConnection(status.state, away));
};
