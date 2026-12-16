/**
 * Settings → Memory's Host card (12-15, ADR 0145): one view decides the switch, the notice, the
 * status line, the write failure, Open hosts, whether the Memory files card is mounted and
 * whether it may read and write.
 */
import { Data } from "effect";

/** What the Daemon last answered for `memory.enabled` on this connection; a failure says why. */
export type SettingRead = Data.TaggedEnum<{
  Loading: Record<never, never>;
  Off: Record<never, never>;
  On: Record<never, never>;
  Failed: { readonly message: string };
}>;

export const SettingRead = Data.taggedEnum<SettingRead>();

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
  ReadFailed: { readonly message: string };
  /** `rereading`: the last value shows while the setting is read again. */
  Off: { readonly rereading: boolean };
  On: { readonly rereading: boolean };
}>;

export const HostMemoryView = Data.taggedEnum<HostMemoryView>();

const known = ({ setting, last }: HostMemoryInput): HostMemoryView =>
  SettingRead.$match(setting, {
    Failed: ({ message }) => HostMemoryView.ReadFailed({ message }),
    On: () => HostMemoryView.On({ rereading: false }),
    Off: () => HostMemoryView.Off({ rereading: false }),
    Loading: () => {
      if (last === "none") return HostMemoryView.Reading();

      return last === "on"
        ? HostMemoryView.On({ rereading: true })
        : HostMemoryView.Off({ rereading: true });
    },
  });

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

/** The files may be read live (lists, brief, lessons, Retry): the pilot is on and allowed here. */
export const canRead = (view: HostMemoryView) => HostMemoryView.$is("On")(view);

/** A failed write of the switch shows beside a value it was about: On or Off, read or re-read. */
export const showsWriteFailure = (view: HostMemoryView) =>
  HostMemoryView.$is("On")(view) || HostMemoryView.$is("Off")(view);

/**
 * Open hosts is the way out: the Host is gone or refused this app. An older Daemon and missing
 * user access are fixed on the Host itself, not in Hosts, so they don't offer it.
 */
export const needsHosts = (view: HostMemoryView) =>
  HostMemoryView.$match(view, {
    Refused: () => true,
    Offline: () => true,
    OlderDaemon: () => false,
    CheckingAccess: () => false,
    NoAccess: () => false,
    Reading: () => false,
    ReadFailed: () => false,
    Off: () => false,
    On: () => false,
  });
