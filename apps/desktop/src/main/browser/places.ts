/**
 * Where each Agent Session's Browser shows (ADR 0169): in Output of the main window, or in a
 * window of its own. Plain data and one derived view (ADR 0145): which sessions are on screen,
 * at which bounds, and which their Hosts are told this app shows.
 */
import type { BrowserAt, BrowserBounds } from "../../shared/browserContract.ts";
import { sessionKey } from "./tabs.ts";

/** The window a request came from, or a view sits in: the main one, or the session's own. */
export type Surface = "output" | "window";

export interface OutputPlace extends BrowserAt {
  readonly bounds: BrowserBounds;
}

export interface WindowPlace extends BrowserAt {
  /** Where its page area is; null until its renderer has laid out, and while it reloads. */
  readonly bounds: BrowserBounds | null;
  /** On screen: neither minimized nor hidden. */
  readonly visible: boolean;
}

export interface Places {
  /** The session whose Browser area Output has open; one at a time. */
  readonly output: OutputPlace | null;
  /** The sessions in windows of their own, by `sessionKey`. */
  readonly windows: ReadonlyMap<string, WindowPlace>;
}

export const NOWHERE: Places = { output: null, windows: new Map() };

export const keyAt = ({ hostKey, sessionId }: BrowserAt) => sessionKey(hostKey, sessionId);

/** The window the session's views belong in, on screen or not. */
export const surfaceOf = (places: Places, key: string): Surface =>
  places.windows.has(key) ? "window" : "output";

const withWindow = (
  places: Places,
  key: string,
  change: (now: WindowPlace) => WindowPlace
): Places => {
  const now = places.windows.get(key);

  return now === undefined
    ? places
    : { ...places, windows: new Map(places.windows).set(key, change(now)) };
};

export const shownAt = (
  places: Places,
  surface: Surface,
  at: BrowserAt,
  bounds: BrowserBounds
): Places =>
  surface === "output"
    ? { ...places, output: { hostKey: at.hostKey, sessionId: at.sessionId, bounds } }
    : withWindow(places, keyAt(at), (now) => ({ ...now, bounds }));

export const hiddenAt = (places: Places, surface: Surface, at: BrowserAt): Places => {
  if (surface === "window")
    return withWindow(places, keyAt(at), (now) => ({ ...now, bounds: null }));

  return places.output !== null && keyAt(places.output) === keyAt(at)
    ? { ...places, output: null }
    : places;
};

/** The window opens on screen, so its session is shown from the start. */
export const poppedOut = (places: Places, { hostKey, sessionId }: BrowserAt): Places => ({
  ...places,
  windows: new Map(places.windows).set(sessionKey(hostKey, sessionId), {
    hostKey,
    sessionId,
    bounds: null,
    visible: true,
  }),
});

export const broughtBack = (places: Places, key: string): Places => {
  const windows = new Map(places.windows);

  windows.delete(key);

  return { ...places, windows };
};

export const windowVisible = (places: Places, key: string, visible: boolean): Places =>
  withWindow(places, key, (now) => ({ ...now, visible }));

/** A session whose active tab is drawn, and where in its own surface. */
export interface Shown extends BrowserAt {
  readonly surface: Surface;
  readonly bounds: BrowserBounds;
}

export interface Layout {
  readonly shown: ReadonlyArray<Shown>;
  /** Sessions this app claims on their Hosts: on screen, even while a menu covers the page. */
  readonly claimed: ReadonlyArray<BrowserAt>;
}

export const layoutOf = ({ output, windows }: Places): Layout => {
  // A popped-out session's page is only in its window, whatever Output last asked for.
  const inOutput = output !== null && !windows.has(keyAt(output)) ? output : null;
  const out = [...windows.values()];

  return {
    shown: [
      ...(inOutput === null ? [] : [{ ...inOutput, surface: "output" as const }]),
      ...out.flatMap(({ hostKey, sessionId, bounds }) =>
        bounds === null ? [] : [{ hostKey, sessionId, bounds, surface: "window" as const }]
      ),
    ],
    claimed: [
      ...(inOutput === null ? [] : [{ hostKey: inOutput.hostKey, sessionId: inOutput.sessionId }]),
      ...out.flatMap(({ hostKey, sessionId, visible }) =>
        visible ? [{ hostKey, sessionId }] : []
      ),
    ],
  };
};
