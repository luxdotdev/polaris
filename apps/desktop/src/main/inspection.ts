import { type DesktopSnapshot, DesktopSnapshot as SnapshotSchema } from "@polaris/protocol";
import { BrowserWindow } from "electron";
import { Effect, Schema } from "effect";
import { inspectionView } from "../shared/inspectionView.ts";
import { inspectionRelay } from "./inspectionRelay.ts";

/** Only Polaris's renderer is inspected; no agent-supplied JavaScript or window id. */
const snapshot = (): Effect.Effect<DesktopSnapshot, unknown> =>
  Effect.tryPromise(async () => ({
    capturedAt: Date.now(),
    windows: await Promise.all(
      BrowserWindow.getAllWindows()
        .filter((window) => !window.isDestroyed())
        .slice(0, 16)
        .map(async (window) => ({
          id: window.id,
          title: window.getTitle().slice(0, 512),
          focused: window.isFocused(),
          bounds: window.getBounds(),
          view: Schema.decodeUnknownSync(Schema.String)(
            await window.webContents.executeJavaScriptInIsolatedWorld(1025, [
              { code: `(${inspectionView.toString()}).call(globalThis)` },
            ])
          ),
        }))
    ),
  })).pipe(Effect.flatMap(Schema.decodeUnknownEffect(SnapshotSchema)));

export const serveInspection = inspectionRelay(snapshot);
