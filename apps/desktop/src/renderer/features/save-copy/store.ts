/**
 * Starts a save (`files.saveCopy`: main shows the save panel and runs the transfer) and turns
 * `files.saveCopyEvents` into one toast per transfer, replaced in place as it moves.
 */
import {
  dismissToast,
  PixelCheckIcon,
  PixelFailedIcon,
  PixelHourglassIcon,
  showToast,
} from "@polaris/ui";
import { Match } from "effect";
import { createElement } from "react";
import { clientCopy } from "../../../shared/clientCopy.ts";
import type { SaveCopyEvent, SaveCopyId, SaveCopyInput } from "../../../shared/saveCopyContract.ts";
import { polaris } from "../bridge.ts";
import { etaOf, type ToastKind, toastViewOf } from "./model.ts";

/** What each transfer was asked for, so Retry can ask again. */
const inputs = new Map<SaveCopyId, SaveCopyInput>();

/** When each transfer's first event arrived, for its time left. */
const started = new Map<SaveCopyId, number>();

let release: (() => void) | null = null;

const ICON = { saving: PixelHourglassIcon, saved: PixelCheckIcon, failed: PixelFailedIcon };

/** A save in flight stays until it ends; a failure waits for Retry a while longer. */
const DURATION: Record<ToastKind, number> = {
  saving: Number.POSITIVE_INFINITY,
  saved: 8000,
  failed: 15000,
};

const actionFor = (event: SaveCopyEvent, action: "cancel" | "reveal" | "retry") =>
  Match.value(action).pipe(
    Match.when("cancel", () => ({
      label: "Cancel",
      emphasis: "secondary" as const,
      onAction: () => void polaris().request("files.cancelSaveCopy", { id: event.id }),
    })),
    Match.when("reveal", () => ({
      label: clientCopy().showApp,
      emphasis: "secondary" as const,
      onAction: () =>
        void polaris().request("files.revealSaved", { localPath: event.localPath ?? "" }),
    })),
    Match.when("retry", () => ({
      label: "Retry",
      onAction: () => {
        const input = inputs.get(event.id);

        if (input !== undefined) void saveCopy(input);
      },
    })),
    Match.exhaustive
  );

/** One event from main: show, replace or take down its transfer's toast. */
export const onSaveCopyEvent = (event: SaveCopyEvent, now: number = Date.now()) => {
  const since = started.get(event.id) ?? now;

  started.set(event.id, since);
  const view = toastViewOf(event, etaOf(event, now - since));

  if (view === null) {
    dismissToast(event.id);
    started.delete(event.id);
    inputs.delete(event.id);

    return;
  }

  if (view.kind !== "saving") started.delete(event.id);

  if (view.kind === "saved") inputs.delete(event.id);

  showToast({
    id: event.id,
    source: "starlight",
    icon: createElement(ICON[view.kind], { size: 16 }),
    title: view.title,
    message: view.message,
    progress: view.progress,
    duration: DURATION[view.kind],
    action: actionFor(event, view.action),
  });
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
      end: () => {
        release = null;
      },
    }
  );
};

/** Asks main to save a copy; null when the save panel was cancelled. */
export const saveCopy = async (input: SaveCopyInput): Promise<SaveCopyId | null> => {
  ensureFeed();
  const result = await polaris().request("files.saveCopy", input);
  const id = result.ok ? result.value : null;

  if (id !== null) inputs.set(id, input);

  return id;
};

/** Tests only: forget every transfer and close the feed. */
export const resetSaveCopy = () => {
  release?.();
  release = null;
  inputs.clear();
  started.clear();
};
