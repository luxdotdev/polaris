import type { ConnectionState } from "@polaris/protocol";
import { useSyncExternalStore } from "react";
import { ShownConnection } from "../home/feed/quiet.ts";
import { useShown } from "../home/feed/shownConnection.ts";
import { awayLabel } from "../home/model/away.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useAfter } from "../runtime/useAfter.ts";
import type { SessionFold } from "./fold.ts";
import { MissingView, ThreadView, threadViewOf } from "./threadView.ts";

const noSubscribe = () => () => undefined;

type ThreadHost = Pick<HostConnection, "name" | "subscribe"> & {
  readonly status: () => { readonly state: ConnectionState };
};

/** A brief drop and a first attempt stay quiet in an open thread. The Aside must explain disabled actions immediately. */
export const useThreadConnection = (
  host: ThreadHost | null,
  fold: SessionFold | null,
  failure: string | null | undefined
) => {
  const state = useSyncExternalStore(
    host?.subscribe ?? noSubscribe,
    () => host?.status().state ?? null
  );

  const shown = useShown(host);
  const label = state === null ? null : awayLabel(state, host?.name ?? null);
  const line = ShownConnection.$is("Away")(shown) ? label : null;

  const view = threadViewOf({
    linked: host !== null,
    fold,
    failure: failure ?? null,
    slow: useAfter(fold === null),
    // With nothing to show, a drop is said at once; a first attempt is only still opening.
    away: line !== null || (fold === null && ShownConnection.$is("Settling")(shown)),
  });

  const openingText = ThreadView.$is("Missing")(view)
    ? MissingView.$match(view.why, {
        Unlinked: () => "This host isn't linked to this iPhone",
        Opening: () => "",
        Connecting: () => "Opening the agent session…",
        Reconnecting: () => label ?? "",
        Failed: ({ reason }) => reason,
      })
    : "";

  return { label, line, openingText, view };
};
