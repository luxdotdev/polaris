import type { ConnectionState } from "@polaris/protocol";
import { useSyncExternalStore } from "react";
import { awayLabel } from "../home/model/away.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useAfter } from "../runtime/useAfter.ts";

const noSubscribe = () => () => undefined;

type ThreadHost = Pick<HostConnection, "name" | "subscribe"> & {
  readonly status: () => { readonly state: ConnectionState };
};

/** Only a brief automatic retry stays quiet in an open thread. The Aside must explain disabled actions immediately. */
export const useThreadConnection = (
  host: ThreadHost | null,
  opening: boolean,
  failure: string | null | undefined
) => {
  const state = useSyncExternalStore(
    host?.subscribe ?? noSubscribe,
    () => host?.status().state ?? null
  );

  const sustained = useAfter(state === "reconnecting");
  const label = state === null ? null : awayLabel(state, host?.name ?? null);
  const line = state === "reconnecting" && !sustained ? null : label;

  const slowToOpen = useAfter(opening);
  const openingText = label ?? failure ?? (slowToOpen ? "Opening the agent session…" : "");

  return { label, line, openingText };
};
