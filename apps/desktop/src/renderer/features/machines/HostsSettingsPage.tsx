/**
 * Settings → Hosts (DESIGN.md, Settings → Hosts redesign; Paper HS-D2, HS-D): the list of
 * hosts, each a collapsed row that opens the host's own page in Settings' panel, and "Add a
 * host", the page's one primary button, which opens the add-machine flow under the list.
 */
import { PlusIcon, SettingsButton } from "@polaris/ui";
import { useEffect, useState } from "react";
import type { MachineView } from "../../../shared/api.ts";
import { AddMachine } from "./AddMachine.tsx";
import { closeAddHost, openAddHost, useAddHost } from "./addHost.ts";
import { useMachines, useNow, useWslDistros } from "./hooks.tsx";
import { HostListRow } from "./list/HostListRow.tsx";
import { HostPage } from "./page/HostPage.tsx";
import { setKeepDaemonsUpToDate } from "./updates/actions.ts";
import { KeepUpToDate } from "./updates/Controls.tsx";
import { useUpgradeClock } from "./updates/UpgradeStatus.tsx";
import { addHint, hostsIntro } from "./wsl.ts";

/** This Mac first, then the remote Hosts in the order they were added. */
const thisMacFirst = (machines: ReadonlyArray<MachineView>) => [
  ...machines.filter((m) => m.alias === null),
  ...machines.filter((m) => m.alias !== null),
];

export interface HostsSettingsPageProps {
  /** Open the add-machine flow at once (the first-run "connect a host" row). */
  readonly adding?: boolean;
}

export const HostsSettingsPage = ({ adding = false }: HostsSettingsPageProps) => {
  const machines = useMachines();
  const { wsl, again } = useWslDistros();
  // Off Windows the answer is `unsupported` and the page reads as it always has.
  const onWindows = wsl !== null && wsl.status !== "unsupported";
  const flow = useAddHost();
  const [opened, setOpened] = useState<string | null>(null);

  // "Connect a host" can open this page again while it is showing.
  useEffect(() => {
    if (adding) {
      openAddHost();
      setOpened(null);
    }
  }, [adding]);

  // Leaving Settings closes the form: an add still on its way never opens a page later.
  useEffect(() => () => void closeAddHost(), []);

  const expiryClock = useUpgradeClock();

  const now = Math.max(
    expiryClock,
    useNow(machines?.some((m) => m.status?.state === "reconnecting") ?? false)
  );

  // A Host just added opens once the machines feed carries it; until then the form says so.
  const added = flow.context.added?.key ?? null;
  const arrived = added !== null && (machines?.some((m) => m.key === added) ?? false);

  // Its page open, the add is done: a Host removed later goes back to the list, not to "Added".
  if (arrived && opened !== added) setOpened(added);

  useEffect(() => {
    if (arrived) closeAddHost();
  }, [arrived]);

  const page = machines?.find((m) => m.key === (opened ?? added)) ?? null;

  const back = () => {
    setOpened(null);
    closeAddHost();
  };

  if (page !== null) return <HostPage key={page.key} machine={page} now={now} onBack={back} />;

  const keep = machines?.find((m) => m.daemon !== null)?.daemon?.keepDaemonsUpToDate ?? null;
  const taken = new Set((machines ?? []).flatMap((m) => (m.alias === null ? [] : [m.alias])));

  return (
    <div
      data-testid="hosts-settings"
      className="gap-panel mx-auto flex w-[680px] max-w-full flex-col py-10"
    >
      <div className="flex flex-col gap-1.5">
        <h1 className="text-title text-text-strong">Hosts</h1>
        <p className="text-body text-text-subtle">{hostsIntro(onWindows)}</p>
      </div>
      <ul className="flex flex-col gap-1.5" aria-label="Hosts">
        {thisMacFirst(machines ?? []).map((machine) => (
          <HostListRow
            key={machine.key}
            machine={machine}
            now={now}
            onOpen={() => setOpened(machine.key)}
          />
        ))}
      </ul>
      {flow.value !== "closed" ? (
        <AddMachine
          taken={taken}
          wsl={wsl}
          onLookAgain={again}
          flow={flow}
          onCancel={closeAddHost}
        />
      ) : (
        <div className="flex items-center gap-3">
          <SettingsButton variant="primary" onClick={openAddHost}>
            <PlusIcon size={12} />
            Add a host
          </SettingsButton>
          <span className="text-caption text-text-subtle">{addHint(onWindows)}</span>
        </div>
      )}
      {keep === null ? null : (
        <div className="border-hairline rounded-card overflow-clip border">
          <KeepUpToDate checked={keep} onChange={setKeepDaemonsUpToDate} />
        </div>
      )}
    </div>
  );
};
