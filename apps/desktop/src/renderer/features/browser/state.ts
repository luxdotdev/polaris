/**
 * Each session's Browser in the renderer: its tabs as main reports them, and the activity dot an
 * agent's tab leaves while the Browser isn't Output's tab.
 */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { BrowserTabEvent } from "../../../shared/browserContract.ts";
import { applyTabEvents, type BrowserTabs, NO_TABS } from "./model.ts";

export interface BrowserUi {
  readonly tabs: BrowserTabs;
  /** An agent opened a tab while the user was in another Output tab. */
  readonly dot: boolean;
}

const EMPTY: BrowserUi = { tabs: NO_TABS, dot: false };

const store = createStore<Readonly<Record<string, BrowserUi>>>(() => ({}));

const patch = (key: string, change: (ui: BrowserUi) => Partial<BrowserUi>) =>
  store.setState((s) => {
    const current = s[key] ?? EMPTY;

    return { ...s, [key]: { ...current, ...change(current) } };
  });

export const useBrowserUi = (key: string): BrowserUi => useStore(store, (s) => s[key] ?? EMPTY);

export const browserUi = (key: string): BrowserUi => store.getState()[key] ?? EMPTY;

export const applyBrowserEvents = (key: string, events: ReadonlyArray<BrowserTabEvent>) =>
  patch(key, (ui) => ({ tabs: applyTabEvents(ui.tabs, events) }));

/** The Browser is Output's tab now: its dot has been seen. */
export const clearBrowserDot = (key: string) => patch(key, () => ({ dot: false }));

export const markBrowserActivity = (key: string) => patch(key, () => ({ dot: true }));

/** Forgets every session's Browser, as a fresh window starts; tests start each case clean. */
export const clearBrowserUi = () => store.setState({}, true);
