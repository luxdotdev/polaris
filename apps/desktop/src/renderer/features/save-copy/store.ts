/**
 * Starts a save (`files.saveCopy`: main shows the save panel and runs the transfer) and turns
 * `files.saveCopyEvents` into one toast per transfer, replaced in place as it moves.
 * Events may arrive before the request answers with their id (ADR 0143): a failure that comes
 * first waits for that answer before it offers Retry.
 */
import {
  dismissToast,
  PixelCheckIcon,
  PixelFailedIcon,
  PixelHourglassIcon,
  showToast,
  type ShowToastOptions,
  type ToastAction,
} from "@polaris/ui";
import { Match } from "effect";
import { createElement } from "react";
import { clientCopy } from "../../../shared/clientCopy.ts";
import type { SaveCopyEvent, SaveCopyId, SaveCopyInput } from "../../../shared/saveCopyContract.ts";
import { polaris } from "../bridge.ts";
import {
  etaOf,
  lostViewOf,
  panelFailedView,
  type ToastKind,
  toastViewOf,
  type TransferToastView,
} from "./model.ts";

interface Transfer {
  /** What it was asked for, once the request answered with its id. */
  readonly input?: SaveCopyInput;
  /** When its first event arrived, for its time left. */
  readonly since?: number;
  /** Its latest progress, to resolve it if the feed ends. */
  readonly saving?: SaveCopyEvent;
  /** It failed before its request answered: Retry waits for the input. */
  readonly failed?: TransferToastView;
}

const transfers = new Map<SaveCopyId, Transfer>();

/** Ids that ended before their request answered; only kept while a request waits. */
const ended = new Set<SaveCopyId>();

let waiting = 0;

let panelFailures = 0;

let release: (() => void) | null = null;

const ICON = { saving: PixelHourglassIcon, saved: PixelCheckIcon, failed: PixelFailedIcon };

/** A save in flight stays until it ends; a failure waits for Retry a while longer. */
const DURATION: Record<ToastKind, number> = {
  saving: Number.POSITIVE_INFINITY,
  saved: 8000,
  failed: 15000,
};

const actionFor = (
  id: SaveCopyId,
  view: TransferToastView,
  localPath: string | undefined,
  retry: SaveCopyInput | undefined
): ToastAction | undefined =>
  Match.value(view.action).pipe(
    Match.when("cancel", () => ({
      label: "Cancel",
      emphasis: "secondary" as const,
      onAction: () => void polaris().request("files.cancelSaveCopy", { id }),
    })),
    Match.when("reveal", () => ({
      label: clientCopy().showApp,
      emphasis: "secondary" as const,
      onAction: () => void polaris().request("files.revealSaved", { localPath: localPath ?? "" }),
    })),
    Match.when("retry", () =>
      retry === undefined ? undefined : { label: "Retry", onAction: () => void saveCopy(retry) }
    ),
    Match.when(null, () => undefined),
    Match.exhaustive
  );

const messageOf = (view: TransferToastView) =>
  Match.value(view.kind).pipe(
    Match.when("saved", () =>
      createElement("code", { className: "font-mono text-caption text-text-strong" }, view.message)
    ),
    Match.when("saving", () => createElement("span", { className: "tabular-nums" }, view.message)),
    Match.orElse(() => view.message)
  );

const show = (
  id: SaveCopyId,
  view: TransferToastView,
  localPath?: string,
  retry?: SaveCopyInput
) => {
  const options: ShowToastOptions = {
    id,
    source: "starlight",
    icon: createElement(ICON[view.kind], { size: 16 }),
    title: view.title,
    message: messageOf(view),
    progress: view.progress,
    progressLabel: view.title,
    quietMessage: view.kind === "saving",
    duration: DURATION[view.kind],
  };

  const action = actionFor(id, view, localPath, retry);

  showToast(action === undefined ? options : { ...options, action });
};

const end = (id: SaveCopyId) => {
  transfers.delete(id);

  if (waiting > 0) ended.add(id);
};

/** One event from main: show, replace or take down its transfer's toast. */
export const onSaveCopyEvent = (event: SaveCopyEvent, now: number = Date.now()) => {
  const transfer = transfers.get(event.id) ?? {};
  const since = transfer.since ?? now;
  const view = toastViewOf(event, etaOf(event, now - since));

  if (view === null) {
    end(event.id);
    dismissToast(event.id);

    return;
  }

  if (view.kind === "saving") transfers.set(event.id, { ...transfer, since, saving: event });
  else if (view.kind === "failed" && transfer.input === undefined && waiting > 0)
    transfers.set(event.id, { failed: view });
  else end(event.id);

  show(event.id, view, event.localPath, transfer.input);
};

/** The request answered with `id`: bind its input, and offer Retry on a failure that came first. */
const bind = (id: SaveCopyId, input: SaveCopyInput) => {
  const transfer = transfers.get(id);

  if (transfer?.failed !== undefined) {
    transfers.delete(id);
    show(id, transfer.failed, undefined, input);
  } else if (transfer !== undefined) transfers.set(id, { ...transfer, input });
  else if (!ended.delete(id)) transfers.set(id, { input });
};

/** Requests answered: what ended or failed unclaimed belongs to no request here. */
const settle = () => {
  if (waiting > 0) return;
  ended.clear();

  for (const [id, transfer] of transfers) if (transfer.failed !== undefined) transfers.delete(id);
};

/** The feed ended: a transfer still saving has no way to finish its toast, so resolve it. */
const lose = () => {
  release = null;

  for (const [id, transfer] of transfers) {
    if (transfer.saving === undefined) continue;
    transfers.delete(id);
    show(id, lostViewOf(transfer.saving));
  }
};

/** Opened before the first request: main may report a transfer before its id comes back. */
const ensureFeed = () => {
  if (release !== null) return;
  release = polaris().subscribe(
    "files.saveCopyEvents",
    {},
    {
      items: (events) => {
        for (const event of events) onSaveCopyEvent(event);
      },
      end: lose,
    }
  );
};

const panelFailed = (input: SaveCopyInput) => {
  panelFailures += 1;
  show(`panel-${panelFailures}`, panelFailedView(input.suggestedName), undefined, input);
};

/** Asks main to save a copy; null when the save panel was cancelled or refused (refused says so). */
export const saveCopy = async (input: SaveCopyInput): Promise<SaveCopyId | null> => {
  ensureFeed();
  waiting += 1;

  try {
    const result = await polaris()
      .request("files.saveCopy", input)
      .catch(() => null);

    if (result === null || !result.ok) {
      panelFailed(input);

      return null;
    }

    if (result.value !== null) bind(result.value, input);

    return result.value;
  } finally {
    waiting -= 1;
    settle();
  }
};

/** Tests only: forget every transfer and close the feed. */
export const resetSaveCopy = () => {
  transfers.clear();
  release?.();
  release = null;
  ended.clear();
  waiting = 0;
};
