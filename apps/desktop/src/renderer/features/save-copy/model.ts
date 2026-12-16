/**
 * Save a copy (ENG-1671): which Hosts offer it, the name it suggests, and what each transfer
 * event's toast says. Pure; `store.ts` wires it to the bridge and the toaster.
 */
import { Match } from "effect";
import type { Capability } from "@polaris/protocol";
import type { HostKind } from "../../../shared/api.ts";
import type { SaveCopyEvent } from "../../../shared/saveCopyContract.ts";
import { formatSize } from "../attachments/model.ts";

/** A file on this machine's own Host (or a WSL distro or socket Host on it) is already here. */
export const isRemoteKind = (kind: HostKind | undefined): boolean =>
  kind === "ssh" || kind === "relay";

/** A folder goes as a ZIP, which only a Daemon that announces `files.archive` can stream. */
export const canSaveKind = (
  entry: "file" | "folder",
  capabilities: ReadonlyArray<Capability>
): boolean => entry === "file" || capabilities.includes("files.archive");

const lastSegment = (path: string) => {
  const trimmed = path.replace(/[\\/]+$/, "");

  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
};

/** The local name the save panel starts with: the file's own, or the folder's with ".zip". */
export const suggestedNameOf = (path: string, entry: "file" | "folder"): string => {
  const name = lastSegment(path) || "folder";

  return entry === "folder" ? `${name}.zip` : name;
};

const UNITS = ["B", "KB", "MB", "GB"] as const;

/** "42 of 180 MB": both in the total's unit, so the two numbers compare at a glance. */
export const bytesOf = (done: number, total: number): string => {
  let unit = 0;

  while (total >= 1024 ** (unit + 1) && unit < UNITS.length - 1) unit++;

  const scale = 1024 ** unit;

  const round = (n: number) =>
    unit === 0 || n / scale >= 10 ? Math.round(n / scale) : (n / scale).toFixed(1);

  return `${round(Math.min(done, total))} of ${round(total)} ${UNITS[unit]}`;
};

/** "9 s left", "3 min left"; nothing until enough has moved to tell. */
export const etaOf = (
  event: Pick<SaveCopyEvent, "bytesDone" | "bytesTotal">,
  elapsedMs: number
): string | null => {
  if (event.bytesTotal === null || event.bytesDone <= 0 || elapsedMs < 1000) return null;
  const left = ((event.bytesTotal - event.bytesDone) / event.bytesDone) * (elapsedMs / 1000);

  if (left < 1) return null;

  return left < 60 ? `${Math.ceil(left)} s left` : `${Math.ceil(left / 60)} min left`;
};

export type ToastKind = "saving" | "saved" | "failed";

export interface TransferToastView {
  readonly kind: ToastKind;
  readonly title: string;
  readonly message: string;
  /** The message is the saved file's local path, shown in mono. */
  readonly path?: boolean;
  /** 0 to 1, null for an unknown total; absent once it's over. */
  readonly progress?: number | null;
  /** None when nothing here can act on it (a Retry with no request to repeat). */
  readonly action: "cancel" | "reveal" | "retry" | null;
}

const HOME = /^(?:\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:[\\/]Users[\\/][^\\/]+)(?=[\\/]|$)/u;

/** A path on this machine under its user's home as `~/…`; any other path as it is. */
export const shortLocalPath = (path: string): string => {
  const home = HOME.exec(path)?.[0];

  return home === undefined ? path : `~${path.slice(home.length)}`;
};

const failureCopy = (error: SaveCopyEvent["error"]): string =>
  Match.value(error ?? "read-failed").pipe(
    Match.when("host-offline", () => "Host offline"),
    Match.when("read-failed", () => "Couldn't read file"),
    Match.when("write-failed", () => "Couldn't write to disk"),
    Match.exhaustive
  );

const savingLine = (event: SaveCopyEvent, eta: string | null) =>
  [
    `From ${event.hostLabel}`,
    event.bytesTotal === null
      ? formatSize(event.bytesDone)
      : bytesOf(event.bytesDone, event.bytesTotal),
    eta,
  ]
    .filter((part) => part !== null)
    .join(" · ");

/** What a transfer's toast says now; null once it's cancelled and the toast should go. */
export const toastViewOf = (event: SaveCopyEvent, eta: string | null): TransferToastView | null =>
  Match.value(event.state).pipe(
    Match.when("saving", () => ({
      kind: "saving" as const,
      title: `Saving ${event.name}`,
      message: savingLine(event, eta),
      progress:
        event.bytesTotal === null || event.bytesTotal === 0
          ? null
          : event.bytesDone / event.bytesTotal,
      action: "cancel" as const,
    })),
    Match.when("saved", () => ({
      kind: "saved" as const,
      title: `Saved ${event.name}`,
      message: shortLocalPath(event.localPath ?? ""),
      path: true,
      action: "reveal" as const,
    })),
    Match.when("failed", () => ({
      kind: "failed" as const,
      title: `Couldn't save ${event.name}`,
      message: failureCopy(event.error),
      action: "retry" as const,
    })),
    Match.when("cancelled", () => null),
    Match.exhaustive
  );

/** The save panel was refused (not cancelled): nothing started, so Retry asks again. */
export const panelFailedView = (name: string): TransferToastView => ({
  kind: "failed",
  title: `Couldn't save ${name}`,
  message: "Couldn't open the save panel",
  action: "retry",
});

/** The feed ended mid-transfer: its outcome is unknown, so the toast stops claiming progress. */
export const lostViewOf = (event: SaveCopyEvent): TransferToastView => ({
  kind: "failed",
  title: `Lost track of saving ${event.name}`,
  message: `From ${event.hostLabel} · it may still finish`,
  action: null,
});
