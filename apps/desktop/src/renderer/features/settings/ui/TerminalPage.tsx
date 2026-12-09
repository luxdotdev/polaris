/**
 * Settings → Terminal (ADR 0143, Rollout): Command Completion on this machine, and
 * Shell Integration for each Host, which Command Completion reads the prompt through.
 */
import {
  SettingsCard,
  SettingsHostRow,
  SettingsPage,
  SettingsSwitch,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { useEffect, useState } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { clientCopy } from "../../../../shared/clientCopy.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { sectionInfo } from "../model/sections.ts";
import { setCommandCompletion, useSettings } from "../store.ts";

/** A Host's switch: loading, its value, or unknown when its Daemon has no such setting. */
type HostSwitch =
  | { readonly kind: "loading" }
  | { readonly kind: "value"; readonly on: boolean }
  | {
      readonly kind: "unknown";
    };

export const shellIntegrationFact = (state: HostSwitch) => {
  if (state.kind === "loading") return "Checking…";

  if (state.kind === "unknown") return "Not available with this host’s daemon";

  return state.on ? "On for new terminals" : "Off for new terminals";
};

const ShellIntegrationRow = ({ host }: { readonly host: HostView }) => {
  const connected = host.status.state === "connected";
  const [state, setState] = useState<HostSwitch>({ kind: "loading" });

  useEffect(() => {
    if (!connected) return undefined;
    let current = true;

    void polaris()
      .request("terminal.shellIntegration", { hostKey: host.key })
      .then((result) => {
        if (!current) return;
        setState(
          result.ok && result.value !== null
            ? { kind: "value", on: result.value }
            : { kind: "unknown" }
        );
      });

    return () => {
      current = false;
    };
  }, [connected, host.key]);

  const change = (on: boolean) => {
    const before = state;

    setState({ kind: "value", on });
    void polaris()
      .request("terminal.setShellIntegration", { hostKey: host.key, enabled: on })
      .then((result) => {
        if (!result.ok) setState(before);
      });
  };

  return (
    <SettingsHostRow
      name={host.label}
      colour={host.colour ?? "var(--color-text-faint)"}
      fact={shellIntegrationFact(state)}
      offline={!connected}
    >
      {state.kind === "value" ? (
        <SettingsSwitch
          aria-label={`Shell integration on ${host.label}`}
          checked={state.on}
          onCheckedChange={change}
        />
      ) : null}
    </SettingsHostRow>
  );
};

export const TerminalPage = () => {
  const info = sectionInfo("terminal");
  const enabled = useSettings((s) => s.commandCompletion);
  const hosts = useApp((s) => s.hosts);
  const [error, setError] = useState<string | null>(null);

  return (
    <SettingsPage title={info.title} blurb={info.blurb}>
      <SettingsCard title="Command completion" status={error ?? `Saved on ${clientCopy().machine}`}>
        <SettingsWell>
          <SettingsToggleRow
            title="Command completion"
            caption="Offer subcommands, options and arguments as you type at a shell prompt"
            checked={enabled}
            onCheckedChange={(on) => void setCommandCompletion(on).then(setError)}
          />
        </SettingsWell>
      </SettingsCard>
      <SettingsCard
        title="Shell integration"
        status="Command completion reads the prompt through it; a change applies to new terminals"
      >
        <SettingsWell>
          {hosts.length === 0 ? (
            <p className="px-panel text-caption text-text-subtle py-3">No hosts yet</p>
          ) : (
            hosts.map((host) => <ShellIntegrationRow key={host.key} host={host} />)
          )}
        </SettingsWell>
      </SettingsCard>
    </SettingsPage>
  );
};
