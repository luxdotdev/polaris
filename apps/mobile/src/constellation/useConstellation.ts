/** One constellation's watch as React state; `follow.ts` subscribes, `feed.ts` resolves the view. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useHostStatus, useLiveHost } from "../runtime/hosts.tsx";
import { useAfter } from "../runtime/useAfter.ts";
import { clockOf } from "../thread/rows.ts";
import {
  type ConstellationWatch,
  constellationShownOf,
  lastFollowed,
  shownConnection,
  watchFor,
} from "./feed.ts";
import { follow, watchStore } from "./follow.ts";
import { useSlowLoad } from "./useSlowLoad.ts";

export { type LeadSession, withLiveness } from "./feed/index.ts";

export { type DigestLedger, foldLedger, ledgerFrom } from "./feed/ledger.ts";

/** An offscreen Home row stops following but keeps the last counts. */
export const useConstellationWatch = (
  connection: HostConnection | null,
  constellationId: string
): ConstellationWatch => {
  const live = useLiveHost(connection);
  const hostId = connection?.hostId;
  const [store] = useState(() => watchStore(constellationId, hostId));
  const watch = useSyncExternalStore(store.subscribe, store.get);

  useEffect(() => {
    if (live === null || hostId === undefined) return;
    const ask = store.open({ hostId, constellationId, epoch: live.epoch });
    const close = follow(live.client, ask, store.step);

    return () => {
      close();
      store.lost(ask, clockOf(new Date()));
    };
  }, [live, hostId, constellationId, store]);

  return watchFor(watch, hostId, constellationId);
};

/** A thread that only needs its transcript cards, not the watch's loading and away lines. */
export const useConstellation = (connection: HostConnection | null, constellationId: string) => {
  const watch = useConstellationWatch(connection, constellationId);
  const followed = lastFollowed(watch, constellationId);

  return useMemo(
    () =>
      followed === null ? { kind: "connecting" as const } : { kind: "live" as const, ...followed },
    [followed]
  );
};

/** One reading for the folded Lead thread and the Duo Output tab. */
export const useConstellationShown = (connection: HostConnection, constellationId: string) => {
  const watch = useConstellationWatch(connection, constellationId);
  const status = useHostStatus(connection);
  const away = useAfter(status.state !== "connected");
  const input = { hostId: connection.hostId, constellationId, epoch: status.epoch };
  const state = shownConnection(status.state, away);
  const shown = constellationShownOf(watch, input, state, connection.name);
  const slow = useSlowLoad(`${input.hostId}/${constellationId}`, shown);

  return slow ? constellationShownOf(watch, input, state, connection.name, slow) : shown;
};
