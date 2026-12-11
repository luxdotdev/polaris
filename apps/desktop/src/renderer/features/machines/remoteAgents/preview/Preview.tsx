/**
 * The Remote agents row in every state on fixtures (`#remote-agents/states`), each in the
 * Remote access card as the host page shows it, under the Polaris Relay and Tailscale rows so
 * the three line up in screenshots. Nothing reaches a host.
 */
import { DEFAULT_REMOTE_AGENT_GRANT } from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { SettingsCard, SettingsWell } from "@polaris/ui";
import { useState } from "react";
import type { RelayRouteView } from "../../../../../shared/linkedDevicesContract.ts";
import { RelayRouteRow } from "../../RelayRoute.tsx";
import { RemoteAccessRow } from "../../RemoteAccess.tsx";
import { createRoot } from "react-dom/client";
import { type PhaseInput, phaseOf } from "../model.ts";
import { type Choice, RemoteAgentsRow } from "../RemoteAgentsRow.tsx";
import { BASE, NOW, STATES } from "./fixtures.ts";

const RELAY: RelayRouteView = {
  state: "on",
  url: "wss://relay.polaris.lux.dev/v1",
  connected: true,
  hostAddress: RelayAddress.make("A".repeat(22)),
  hostNoiseKey: "AAAA",
};

const TAILSCALE = { state: "off", url: null, hostName: null, reason: null } as const;

const noop = () => undefined;

const State = ({ name, input }: { readonly name: string; readonly input: Partial<PhaseInput> }) => {
  const phase = phaseOf({ ...BASE, ...input });

  const view = input.view;

  // As the host page does: the route's own choice once on, even while its host is offline.
  const [choice, setChoice] = useState<Choice>(
    view?.state === "on"
      ? { grant: view.grant, permissionMode: view.permissionMode }
      : { grant: DEFAULT_REMOTE_AGENT_GRANT, permissionMode: null }
  );

  return (
    <div className="flex flex-col gap-2" data-testid={`remote-agents-state-${name}`}>
      <span className="text-caption text-text-subtle font-mono uppercase">{name}</span>
      <SettingsCard title="Remote access" aside="Each route off until you turn it on">
        <SettingsWell>
          <RelayRouteRow
            hostLabel="studio"
            route={RELAY}
            linked={1}
            own={false}
            draft=""
            busy={false}
            onOwn={noop}
            onDraft={noop}
            onChange={noop}
          />
          <RemoteAccessRow status={TAILSCALE} busy={false} onChange={noop} />
          <RemoteAgentsRow
            phase={phase}
            choice={choice}
            busy={input.turningOn === true}
            now={NOW}
            onSwitch={() => undefined}
            onChoice={setChoice}
            onSignIn={() => undefined}
            onRevoke={() => undefined}
            onRetry={() => undefined}
          />
        </SettingsWell>
      </SettingsCard>
    </div>
  );
};

export const mountRemoteAgentsPreview = (root: HTMLElement) => {
  createRoot(root).render(
    <div className="bg-bg min-h-screen p-8" data-testid="remote-agents-preview">
      <div className="mx-auto grid max-w-[1200px] grid-cols-2 items-start gap-6">
        {STATES.map(([name, input]) => (
          <State key={name} name={name} input={input} />
        ))}
      </div>
    </div>
  );

  return () => undefined;
};
