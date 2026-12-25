/** Each connection's quiet track, shared by every screen, with the app's own returns to the front. */
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import {
  type QuietSource,
  type QuietTrack,
  type Resumes,
  ShownConnection,
  trackQuiet,
} from "./quiet.ts";

/** Coming back from the background; a glance at Notification Center isn't one. */
const appResumes = (): Resumes => {
  const listeners = new Set<() => void>();
  let at: number | null = null;
  let behind = AppState.currentState === "background";

  AppState.addEventListener("change", (state) => {
    if (state === "background") behind = true;

    if (state !== "active" || !behind) return;
    behind = false;
    at = Date.now();

    for (const listener of listeners) listener();
  });

  return {
    at: () => at,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
};

let resumes: Resumes | null = null;

const tracks = new WeakMap<QuietSource, QuietTrack>();

export const quietTrackOf = (source: QuietSource): QuietTrack => {
  const known = tracks.get(source);

  if (known !== undefined) return known;
  resumes ??= appResumes();
  const track = trackQuiet(source, resumes);

  tracks.set(source, track);

  return track;
};

const CONNECTED = ShownConnection.Connected();

const noSubscribe = () => () => undefined;

/** What to say of this connection now; no connection reads as connected. */
export const useShown = (source: QuietSource | null): ShownConnection => {
  const track = source === null ? null : quietTrackOf(source);

  return useSyncExternalStore(track?.subscribe ?? noSubscribe, track?.get ?? (() => CONNECTED));
};
