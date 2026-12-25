/**
 * Explicit view state (ADR 0145) for where a session's Browser is, as main says it (ADR 0170):
 * in Output, or in a window of its own.
 */
import { Data } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { BrowserAt } from "../../../shared/browserContract.ts";

export type PlaceView = Data.TaggedEnum<{
  /** Main hasn't said which are out: drawing the page area here could take it from its window. */
  NotReady: Record<never, never>;
  Here: Record<never, never>;
  Out: Record<never, never>;
}>;

export const PlaceView = Data.taggedEnum<PlaceView>();

export const placeOf = (out: ReadonlySet<string> | null, key: string): PlaceView => {
  if (out === null) return PlaceView.NotReady();

  return out.has(key) ? PlaceView.Out() : PlaceView.Here();
};

/** The popped-out sessions by `browserKey`; null until main's first word. */
const store = createStore<{ readonly out: ReadonlySet<string> | null }>(() => ({ out: null }));

const keyOf = ({ hostKey, sessionId }: BrowserAt) => `${hostKey}\u0000${sessionId}`;

export const setBrowsersOut = (windows: ReadonlyArray<BrowserAt> | null) =>
  store.setState({ out: windows === null ? null : new Set(windows.map(keyOf)) });

export const usePlace = (key: string): PlaceView =>
  placeOf(
    useStore(store, (s) => s.out),
    key
  );

export const useBrowsersOut = () => useStore(store, (s) => s.out);

export const isBrowserOut = (at: BrowserAt) => store.getState().out?.has(keyOf(at)) ?? false;
