/**
 * Settings → Sessions' "Archive dormant sessions" card: when each Host archives its dormant
 * sessions (ENG-384), saved on the Host, which archives them on its own; shown at once,
 * reloaded if the Host refuses. Then whether archive deletes merged branches.
 */
import {
  SettingsButton,
  SettingsCard,
  SettingsHostRow,
  type SettingsOption,
  SettingsSelect,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { useEffect } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { mayDeleteMergedBranch } from "../../session/deviceGrants.ts";
import { showRefusal } from "../../session/dispatch.ts";
import { hasCapability } from "../../session/hooks.ts";
import { setSessionPrefs, useSettings } from "../store.ts";
import {
  type AfterDays,
  ArchiveView,
  archiveViewOf,
  autoArchives,
  useArchiveSnapshot,
} from "./archiveMachine.ts";

const CHOICES = [1, 3, 7, 14, 30];

const NEVER = "never";

const label = (days: number) => (days === 1 ? "After 1 day" : `After ${days} days`);

/** A host without a colour of its own takes a neutral square. */
export const hostColour = (host: Pick<HostView, "colour">) =>
  host.colour ?? "var(--color-text-subtle)";

const optionsFor = (afterDays: AfterDays): ReadonlyArray<SettingsOption<string>> => {
  const days =
    afterDays === null || CHOICES.includes(afterDays)
      ? CHOICES
      : [...CHOICES, afterDays].toSorted((a, b) => a - b);

  return [
    ...days.map((d) => ({ value: String(d), label: label(d) })),
    { value: NEVER, label: "Never" },
  ];
};

const HostAutoArchive = ({ host }: { readonly host: HostView }) => {
  const connected = host.status.state === "connected";
  const { epoch } = host.status;
  const view = archiveViewOf(useArchiveSnapshot(host.key), connected);

  useEffect(() => {
    if (connected) void autoArchives.read(host.key);
  }, [connected, epoch, host.key]);

  const save = async (next: AfterDays) => {
    const refusal = await autoArchives.save(host.key, next);

    if (refusal !== null) showRefusal("Couldn't save auto-archive", refusal);
  };

  const selectLabel = `Archive dormant sessions on ${host.label}`;

  const control = ArchiveView.$match(view, {
    Offline: () => null,
    Loading: () => (
      <SettingsSelect
        label={selectLabel}
        value={undefined}
        options={[]}
        placeholder="Loading…"
        disabled
        onChange={() => {}}
      />
    ),
    Failed: ({ message }) => (
      <>
        <span className="text-caption text-text-subtle truncate" role="status">
          Couldn't read: {message}
        </span>
        <SettingsButton onClick={() => void autoArchives.read(host.key)}>Retry</SettingsButton>
      </>
    ),
    Value: ({ afterDays }) => (
      <SettingsSelect
        label={selectLabel}
        value={afterDays === null ? NEVER : String(afterDays)}
        options={optionsFor(afterDays)}
        onChange={(value) => void save(value === NEVER ? null : Number(value))}
      />
    ),
  });

  return (
    <SettingsHostRow
      name={host.label}
      colour={hostColour(host)}
      offline={ArchiveView.$is("Offline")(view)}
    >
      {control}
    </SettingsHostRow>
  );
};

export const ArchiveCard = () => {
  const deleteMerged = useSettings((s) => s.sessions.deleteMergedBranch);

  const hosts = useApp((s) => s.hosts).filter((host) =>
    hasCapability(host, "sessions.auto-archive")
  );

  return (
    <SettingsCard
      title="Archive dormant sessions"
      aside="Per host"
      status="Pinned and constellation sessions are kept"
    >
      <SettingsWell>
        {hosts.map((host) => (
          <HostAutoArchive key={host.key} host={host} />
        ))}
        {mayDeleteMergedBranch() ? (
          <SettingsToggleRow
            title="Delete merged branches"
            checked={deleteMerged}
            onCheckedChange={(on) => setSessionPrefs({ deleteMergedBranch: on })}
          />
        ) : null}
      </SettingsWell>
    </SettingsCard>
  );
};
