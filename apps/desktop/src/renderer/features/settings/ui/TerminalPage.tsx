/**
 * Settings → Terminal (ADR 0144, Rollout): Command Completion on this machine, and
 * Shell Integration for each Host, which Command Completion reads the prompt through.
 */
import {
  SettingsButton,
  SettingsCard,
  SettingsHostRow,
  SettingsPage,
  SettingsSwitch,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { clientCopy } from "../../../../shared/clientCopy.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { sectionInfo } from "../model/sections.ts";
import { setCommandCompletion, useSettings } from "../store.ts";

/**
 * A Host's switch: loading, its value (with why a save was refused), unsupported when
 * its Daemon has no such setting, or unreadable when asking failed.
 */
type HostSwitch =
  | { readonly kind: "loading" }
  | {
      readonly kind: "value";
      readonly on: boolean;
      /** A save that was refused: the value asked for, and why. */
      readonly refused: { readonly wanted: boolean; readonly message: string } | null;
    }
  | { readonly kind: "unsupported" }
  | { readonly kind: "unreadable"; readonly message: string };

/** What an older Daemon answers for a setting it doesn't have. */
const UNKNOWN_SETTING = /Unknown host setting/u;

export const shellIntegrationFact = (state: HostSwitch) => {
  switch (state.kind) {
    case "loading":
      return "Checking…";
    case "unsupported":
      return "Not available with this host’s daemon";
    case "unreadable":
      return `Couldn’t check: ${state.message}`;
    case "value":
      if (state.refused !== null)
        return `Couldn’t turn it ${state.refused.wanted ? "on" : "off"}: ${state.refused.message}`;

      return state.on ? "On for new terminals" : "Off for new terminals";
  }
};

type ReadResult =
  | { readonly ok: true; readonly value: boolean | null }
  | { readonly ok: false; readonly error: { readonly message: string } };

const switchOf = (result: ReadResult): HostSwitch => {
  if (result.ok)
    return result.value === null
      ? { kind: "unsupported" }
      : { kind: "value", on: result.value, refused: null };

  return UNKNOWN_SETTING.test(result.error.message)
    ? { kind: "unsupported" }
    : { kind: "unreadable", message: result.error.message };
};

// The same Host may be reopened in Settings before its last write finishes.
type Save = () => Promise<void>;

type WriteQueue = { next?: Save; readonly idle: Promise<void> };

const pendingWrites = new Map<string, WriteQueue>();

const saveLatest = (hostKey: string, save: Save) => {
  const active = pendingWrites.get(hostKey);

  if (active) {
    active.next = save;

    return;
  }

  const idle = Promise.withResolvers<void>();
  const queue: WriteQueue = { idle: idle.promise };
  pendingWrites.set(hostKey, queue);
  void (async () => {
    try {
      let write: Save | undefined = save;

      while (write) {
        delete queue.next;
        await write();
        write = queue.next;
      }
    } finally {
      pendingWrites.delete(hostKey);
      idle.resolve();
    }
  })();
};

const ShellIntegrationRow = ({ host }: { readonly host: HostView }) => {
  const connected = host.status.state === "connected";
  const [reads, setReads] = useState(0);

  const [read, setRead] = useState<{ readonly key: string; readonly state: HostSwitch } | null>(
    null
  );

  // Each new connection (its epoch) and each Retry is a fresh read, loading until answered.
  const readKey = `${host.status.epoch}:${reads}`;
  const state: HostSwitch = read?.key === readKey ? read.state : { kind: "loading" };
  /** The value the Host last confirmed, by a read or an accepted save. */
  const confirmed = useRef<boolean | null>(null);
  const saves = useRef(0);

  useEffect(() => {
    if (!connected) return undefined;
    let current = true;

    void (async () => {
      await pendingWrites.get(host.key)?.idle;

      if (!current) return;
      const result = await polaris().request("terminal.shellIntegration", { hostKey: host.key });

      if (!current) return;
      const next = switchOf(result);

      confirmed.current = next.kind === "value" ? next.on : null;
      setRead({ key: readKey, state: next });
    })();

    return () => {
      current = false;
    };
  }, [connected, host.key, readKey]);

  // Overlapping saves: only the latest one's answer moves the switch.
  const change = (on: boolean) => {
    const save = ++saves.current;

    setRead({ key: readKey, state: { kind: "value", on, refused: null } });
    saveLatest(host.key, async () => {
      const result = await polaris().request("terminal.setShellIntegration", {
        hostKey: host.key,
        enabled: on,
      });

      if (result.ok) confirmed.current = on;

      if (result.ok || save !== saves.current) return;
      setRead({
        key: readKey,
        state: {
          kind: "value",
          on: confirmed.current ?? !on,
          refused: { wanted: on, message: result.error.message },
        },
      });
    });
  };

  const fact = shellIntegrationFact(state);
  const failed = state.kind === "unreadable" || (state.kind === "value" && state.refused !== null);

  return (
    <SettingsHostRow
      name={host.label}
      colour={host.colour ?? "var(--color-text-faint)"}
      fact={
        <span role={failed ? "status" : undefined} title={fact}>
          {fact}
        </span>
      }
      offline={!connected}
    >
      {state.kind === "value" ? (
        <SettingsSwitch
          aria-label={`Shell integration on ${host.label}`}
          checked={state.on}
          onCheckedChange={change}
        />
      ) : null}
      {state.kind === "unreadable" ? (
        <SettingsButton variant="ghost" onClick={() => setReads((n) => n + 1)}>
          Retry
        </SettingsButton>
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
