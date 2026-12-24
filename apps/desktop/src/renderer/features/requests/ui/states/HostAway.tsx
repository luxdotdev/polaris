/**
 * Requests while its Host isn't connected, as Traces says it (DESIGN.md, Requests → States): only
 * Reconnecting promises to come back by itself. What Requests already read stays readable.
 */
import type { ConnectionState } from "@polaris/protocol";
import { EmptyState, PixelAlertIcon, PlugIcon } from "@polaris/ui";
import { useApp } from "../../../../shell/hooks.ts";

type Away = Exclude<ConnectionState, "connected">;

const COPY: Readonly<Record<Away, (host: string) => { title: string; fact: string }>> = {
  reconnecting: (host) => ({
    title: `Reconnecting to ${host}…`,
    fact: "Requests send again once its daemon answers",
  }),
  offline: (host) => ({
    title: `${host} is offline`,
    fact: "Polaris keeps trying; requests send again once its daemon answers",
  }),
  "needs-attention": (host) => ({
    title: `${host} needs attention`,
    fact: "Settings → Hosts says what happened; requests send once it's connected",
  }),
};

/** "Vega Studio is offline": the panel's title, and the sidebar's line for what isn't read yet. */
export const awayTitle = (state: Away, host: string) => COPY[state](host).title;

/** The Host's Connection State (undefined before it is known) and its name. */
export const useHostFacts = (hostKey: string) => {
  const host = useApp((s) => s.hosts.find((h) => h.key === hostKey));

  return { state: host?.status.state, label: host?.label ?? "this host" };
};

export const HostAway = ({ state, host }: { readonly state: Away; readonly host: string }) => {
  const { title, fact } = COPY[state](host);

  return (
    <div className="grid flex-1 place-items-center" data-testid={`requests-host-${state}`}>
      <EmptyState
        icon={
          state === "needs-attention" ? (
            <PixelAlertIcon size={24} className="text-text-strong" />
          ) : (
            <PlugIcon size={20} className="text-text-strong" />
          )
        }
        title={title}
        fact={fact}
      />
    </div>
  );
};
