/** Each connection's quiet track, shared by every screen. */
import { useSyncExternalStore } from "react";
import { type QuietSource, type QuietTrack, ShownConnection, trackQuiet } from "./quiet.ts";

const tracks = new WeakMap<QuietSource, QuietTrack>();

export const quietTrackOf = (source: QuietSource): QuietTrack => {
  const known = tracks.get(source);

  if (known !== undefined) return known;
  const track = trackQuiet(source);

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
