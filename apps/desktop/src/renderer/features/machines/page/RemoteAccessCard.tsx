/**
 * The host page's Remote access card (Paper HS-D; D2, D2b): one flow-line row per route the
 * host's daemon offers, the Polaris Relay, Tailscale and Remote agents, each off until the user
 * turns it on, and the relay address in the footer. Offline, Web App access and Remote agents stay,
 * as last seen.
 */
import { SettingsCard, SettingsWell } from "@polaris/ui";
import type { ReactNode } from "react";
import type { MachineView } from "../../../../shared/api.ts";
import { RelayRouteRow, relayAddress, useRelayRoute } from "../RelayRoute.tsx";
import { RemoteAccess } from "../RemoteAccess.tsx";
import { RemoteAgents, seenRemoteAgents } from "../remoteAgents/index.tsx";
import {
  seenWebAppAccess,
  WEB_APP_ACCESS_CAPABILITY,
  WebAppAccess,
} from "../../settings/webAppAccess/index.tsx";

/** Which routes a connected host's daemon offers; empty otherwise. */
export const routesOf = (machine: MachineView) => {
  if (machine.status?.state !== "connected")
    return {
      relay: false,
      tailscale: false,
      webApp: seenWebAppAccess(machine.key),
      remoteAgents: seenRemoteAgents(machine.key),
    };
  const capabilities: ReadonlyArray<string> = machine.status.capabilities;

  return {
    relay: capabilities.includes("linked-devices"),
    tailscale: capabilities.includes("remote-access"),
    webApp: capabilities.includes(WEB_APP_ACCESS_CAPABILITY),
    remoteAgents: capabilities.includes("remote-agents"),
  };
};

/** Whether the card has a row to show. */
export const hasRoutes = (machine: MachineView) => {
  const routes = routesOf(machine);

  return routes.relay || routes.tailscale || routes.webApp || routes.remoteAgents;
};

const online = (machine: MachineView) => machine.status?.state === "connected";

const Card = ({
  status,
  children,
}: {
  readonly status?: ReactNode;
  readonly children: ReactNode;
}) => (
  <SettingsCard
    title="Remote access"
    aside="Each route off until you turn it on"
    status={status}
    data-testid="remote-access-card"
  >
    <SettingsWell>{children}</SettingsWell>
  </SettingsCard>
);

/** With the relay: the address it uses or would use, Polaris Cloud's or typed, is the footer's mono line. */
const WithRelay = ({
  machine,
  tailscale,
  remoteAgents,
}: {
  readonly machine: MachineView;
  readonly tailscale: boolean;
  readonly remoteAgents: boolean;
}) => {
  const capabilities: ReadonlyArray<string> =
    machine.status?.state === "connected" ? machine.status.capabilities : [];

  const relay = useRelayRoute(
    machine.key,
    undefined,
    capabilities.includes("linked-devices.relay-url")
  );

  const address = relayAddress(relay.route, relay.own, relay.draft);

  // A URL is case-sensitive: the footer's kicker keeps its letters as they are.
  return (
    <Card status={address === "" ? "No relay set" : <span className="normal-case">{address}</span>}>
      <RelayRouteRow hostLabel={machine.label} {...relay} />
      {capabilities.includes(WEB_APP_ACCESS_CAPABILITY) ? (
        <WebAppAccess hostKey={machine.key} hostLabel={machine.label} online={online(machine)} />
      ) : null}
      {tailscale ? <RemoteAccess hostKey={machine.key} /> : null}
      {remoteAgents ? <RemoteAgents hostKey={machine.key} online={online(machine)} /> : null}
    </Card>
  );
};

export const RemoteAccessCard = ({ machine }: { readonly machine: MachineView }) => {
  const { relay, tailscale, webApp, remoteAgents } = routesOf(machine);

  if (relay)
    return <WithRelay machine={machine} tailscale={tailscale} remoteAgents={remoteAgents} />;

  return tailscale || webApp || remoteAgents ? (
    <Card>
      {webApp ? (
        <WebAppAccess hostKey={machine.key} hostLabel={machine.label} online={online(machine)} />
      ) : null}
      {tailscale ? <RemoteAccess hostKey={machine.key} /> : null}
      {remoteAgents ? <RemoteAgents hostKey={machine.key} online={online(machine)} /> : null}
    </Card>
  ) : null;
};
