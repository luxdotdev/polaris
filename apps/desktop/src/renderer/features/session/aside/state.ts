/** The Aside tab's state on this device, per Agent Session (the session's `uiKey`). */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export interface AsideUi {
  /** The Aside tab is picked in Output. */
  readonly shown: boolean;
  /** The tab's own composer. */
  readonly draft: string;
  /** An `aside.ask` is on its way. */
  readonly asking: boolean;
  /** Why the last ask, stop or clear didn't go through. */
  readonly refusal: string | null;
  /** A cleared Aside opened from history; null shows the open one. */
  readonly viewing: string | null;
}

export const EMPTY_ASIDE_UI: AsideUi = {
  shown: false,
  draft: "",
  asking: false,
  refusal: null,
  viewing: null,
};

const store = createStore<Readonly<Record<string, AsideUi>>>(() => ({}));

export const asideUi = (key: string): AsideUi => store.getState()[key] ?? EMPTY_ASIDE_UI;

export const useAsideUi = (key: string): AsideUi =>
  useStore(store, (s) => s[key] ?? EMPTY_ASIDE_UI);

export const patchAsideUi = (key: string, change: Partial<AsideUi>) =>
  store.setState((s) => ({ ...s, [key]: { ...(s[key] ?? EMPTY_ASIDE_UI), ...change } }));

export const setAsideShown = (key: string, shown: boolean) => patchAsideUi(key, { shown });

/** Whether Output shows the Aside tab: picked, and nothing in front of it (`available`). */
export const useAsideOn = (key: string, available: boolean) =>
  useStore(store, (s) => s[key]?.shown === true) && available;
