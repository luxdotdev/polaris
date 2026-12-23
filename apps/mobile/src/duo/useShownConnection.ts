import { useSyncExternalStore } from "react";
import { shownConnection } from "../constellation/feed.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useAfter } from "../runtime/useAfter.ts";

const noSubscribe = () => () => undefined;

/** The Host's Connection State, a brief reconnect kept quiet; null connection reads connected. */
export const useShownConnection = (connection: HostConnection | null) => {
  const state = useSyncExternalStore(
    connection?.subscribe ?? noSubscribe,
    () => connection?.status().state ?? "connected"
  );

  return shownConnection(state, useAfter(state !== "connected"));
};
