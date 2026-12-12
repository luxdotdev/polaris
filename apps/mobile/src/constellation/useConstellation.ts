/** One constellation's watch as React state; `follow.ts` subscribes, `feed.ts` resolves the view. */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useLiveHost } from "../runtime/hosts.tsx";
import type { ConstellationWatch } from "./feed.ts";
import { follow, watchStore } from "./follow.ts";

/**
 * The constellation's watch; resolve it with `constellationShownOf`. Without a connection it
 * keeps what it last had, so a Home row scrolled away keeps its counts.
 */
export const useConstellation = (
  connection: HostConnection | null,
  constellationId: string
): ConstellationWatch => {
  const live = useLiveHost(connection);
  const [store] = useState(() => watchStore(constellationId));

  useEffect(() => {
    if (live === null) return;
    const ask = store.open({ constellationId, epoch: live.epoch });

    return follow(live.client, ask, store.step);
  }, [live, constellationId, store]);

  return useSyncExternalStore(store.subscribe, store.get);
};
