/**
 * Restart daemon on one host page (HS-D4): Confirm only when something would be interrupted,
 * then Restarting until `machines.restartDaemon` answers Back or Failed. Snapshots live in
 * `restartStore` keyed by `hostKey` so an in-flight restart survives leaving the page. Leaving
 * drops a preview, Confirm or the Back note; Back also clears on its own after an hour
 * (ADR 0145, 07-1).
 */
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement, useCallback, useEffect, useSyncExternalStore } from "react";
import type { RestartPreviewView } from "../../../../shared/restart.ts";
import { call } from "../hooks.tsx";
import { type RestartState, restartStateOf, restartStore } from "./machine.ts";
import { needsConfirm } from "./model.ts";

export type { RestartState } from "./machine.ts";

/** How long "Daemon restarted" stays when the user doesn't leave the page. */
export const BACK_NOTE_MS = 60 * 60_000;

export interface Restart {
  readonly state: RestartState;
  /** Restart daemon…: asks first when something would be interrupted. */
  readonly begin: () => void;
  readonly confirm: () => void;
  /** Closes an open Confirm panel; ignored while previewing or restarting. */
  readonly cancel: () => void;
  /** Dismisses Failed or Back back to idle; ignored while previewing or restarting. */
  readonly dismiss: () => void;
}

const workingCount = (preview: RestartPreviewView | null) =>
  preview?.interrupts?.workingSessions.length ?? null;

let attempts = 0;

const executeRestart = async (hostKey: string, attempt: number) => {
  try {
    const result = await call("machines.restartDaemon", { hostKey });

    if (result === null) {
      restartStore.send(hostKey, { type: "abort", attempt });

      return;
    }

    switch (result.outcome) {
      case "back":
        restartStore.send(hostKey, { type: "back", attempt, result, at: Date.now() });

        return;
      case "failed":
        restartStore.send(hostKey, { type: "fail", attempt, result });

        return;
      default:
        // Refused, or another Polaris home holds the sign-in task: nothing ran.
        if (restartStore.send(hostKey, { type: "abort", attempt })) {
          showToast({
            source: "starlight",
            icon: createElement(PixelFailedIcon),
            title: "The daemon wasn't restarted",
            message: result.message,
          });
        }
    }
  } catch {
    restartStore.send(hostKey, { type: "abort", attempt });
  }
};

export const beginRestart = (hostKey: string) => {
  const attempt = ++attempts;

  if (!restartStore.send(hostKey, { type: "begin", attempt })) return;

  void call("machines.restartPreview", { hostKey })
    .then((preview) => {
      if (preview === null || !preview.available) {
        restartStore.send(hostKey, { type: "previewCancel", attempt });

        return;
      }

      if (needsConfirm(preview)) {
        restartStore.send(hostKey, { type: "previewConfirm", attempt, preview });

        return;
      }

      const moved = restartStore.send(hostKey, {
        type: "previewRun",
        attempt,
        stoppedAt: Date.now(),
        turns: workingCount(preview),
      });

      if (moved) void executeRestart(hostKey, attempt);
    })
    .catch(() => {
      restartStore.send(hostKey, { type: "previewCancel", attempt });
    });
};

export const confirmRestart = (hostKey: string) => {
  const snap = restartStore.get(hostKey);
  const current = restartStateOf(snap);

  if (current.step !== "confirm") return;
  const attempt = ++attempts;

  const moved = restartStore.send(hostKey, {
    type: "confirm",
    attempt,
    stoppedAt: Date.now(),
    turns: workingCount(current.preview),
  });

  if (moved) void executeRestart(hostKey, attempt);
};

export const cancelRestart = (hostKey: string) => {
  restartStore.send(hostKey, { type: "cancel" });
};

export const dismissRestart = (hostKey: string) => {
  restartStore.send(hostKey, { type: "dismiss" });
};

/** Clears every host's restart state; tests share this store. */
export const resetDaemonRestarts = () => {
  restartStore.clear();
};

export const useRestart = (hostKey: string): Restart => {
  const snapshot = useSyncExternalStore(restartStore.subscribe, () => restartStore.get(hostKey));
  const state = restartStateOf(snapshot);

  // Leaving the page drops a preview, Confirm or the Back note; an in-flight restart survives.
  useEffect(
    () => () => {
      restartStore.send(hostKey, { type: "leave" });
    },
    [hostKey]
  );

  const backAt = state.step === "back" ? state.at : null;

  useEffect(() => {
    if (backAt === null) return undefined;

    const timer = setTimeout(
      () => restartStore.send(hostKey, { type: "dismissBack" }),
      BACK_NOTE_MS
    );

    return () => clearTimeout(timer);
  }, [hostKey, backAt]);

  const begin = useCallback(() => beginRestart(hostKey), [hostKey]);
  const confirm = useCallback(() => confirmRestart(hostKey), [hostKey]);
  const cancel = useCallback(() => cancelRestart(hostKey), [hostKey]);
  const dismiss = useCallback(() => dismissRestart(hostKey), [hostKey]);

  return { state, begin, confirm, cancel, dismiss };
};
