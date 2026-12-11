/**
 * Settings → Memory's Host card (12-15, ADR 0145): one view decides the switch, the notice, the
 * write failure, Open hosts and whether the Memory files card is mounted.
 */
import { Data } from "effect";

/** What the Daemon last answered for `memory.enabled` on this connection. */
export type SettingRead = "loading" | "failed" | "off" | "on";

export interface HostMemoryInput {
  readonly connected: boolean;
  readonly supported: boolean;
  /** A live refusal on this epoch, before the access feed says so. */
  readonly denied: boolean;
  readonly access: "unknown" | "held" | "other";
  readonly setting: SettingRead;
  /** The last value read, kept through a re-read and a lost connection. */
  readonly last: "none" | "off" | "on";
}

export type HostMemoryView = Data.TaggedEnum<{
  Refused: Record<never, never>;
  /** Read-only until the Host reconnects; `files` when the last view had the pilot on. */
  Offline: { readonly files: boolean };
  OlderDaemon: Record<never, never>;
  CheckingAccess: Record<never, never>;
  NoAccess: Record<never, never>;
  Reading: Record<never, never>;
  ReadFailed: Record<never, never>;
  /** `rereading`: the last value shows while the setting is read again. */
  Off: { readonly rereading: boolean };
  On: { readonly rereading: boolean };
}>;

export const HostMemoryView = Data.taggedEnum<HostMemoryView>();

const known = ({ setting, last }: HostMemoryInput): HostMemoryView => {
  if (setting === "failed") return HostMemoryView.ReadFailed();

  if (setting !== "loading")
    return setting === "on"
      ? HostMemoryView.On({ rereading: false })
      : HostMemoryView.Off({ rereading: false });

  if (last === "none") return HostMemoryView.Reading();

  return last === "on"
    ? HostMemoryView.On({ rereading: true })
    : HostMemoryView.Off({ rereading: true });
};

export const hostMemoryViewOf = (input: HostMemoryInput): HostMemoryView => {
  if (input.denied) return HostMemoryView.Refused();

  if (!input.connected)
    return HostMemoryView.Offline({ files: input.last === "on" && input.access !== "other" });

  if (!input.supported) return HostMemoryView.OlderDaemon();

  if (input.access === "unknown") return HostMemoryView.CheckingAccess();

  if (input.access === "other") return HostMemoryView.NoAccess();

  return known(input);
};

/** The Memory files card is mounted: the pilot is on, live or in the last loaded view. */
export const showsFiles = (view: HostMemoryView) =>
  HostMemoryView.$match(view, {
    Offline: ({ files }) => files,
    On: () => true,
    Off: () => false,
    Refused: () => false,
    OlderDaemon: () => false,
    CheckingAccess: () => false,
    NoAccess: () => false,
    Reading: () => false,
    ReadFailed: () => false,
  });

/** The switch can be written: a settled value on a live, allowed connection. */
export const canWrite = (view: HostMemoryView) =>
  (HostMemoryView.$is("On")(view) || HostMemoryView.$is("Off")(view)) && !view.rereading;

/** Open hosts is the way out: the Host is gone or refused this app. */
export const needsHosts = (view: HostMemoryView) =>
  HostMemoryView.$is("Refused")(view) || HostMemoryView.$is("Offline")(view);
