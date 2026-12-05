/**
 * The model picker's filter (All or Security), kept in `localStorage` on this Mac so every
 * picker opens on the one last chosen, after a restart too. One choice for every Harness.
 */
import { useSyncExternalStore } from "react";
import type { ModelFilter } from "./model/security.ts";

export const MODEL_FILTER_KEY = "polaris.modelPicker.filter";

const listeners = new Set<() => void>();

const read = (): ModelFilter => {
  try {
    return localStorage.getItem(MODEL_FILTER_KEY) === "security" ? "security" : "all";
  } catch {
    return "all";
  }
};

let current: ModelFilter = read();

export const setModelFilter = (next: ModelFilter) => {
  current = next;

  try {
    localStorage.setItem(MODEL_FILTER_KEY, next);
  } catch {
    // Storage can be unavailable; the choice still holds for this run.
  }

  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const useModelFilter = (): ModelFilter => useSyncExternalStore(subscribe, () => current);

/** Reads the stored choice again, as a fresh launch would. */
export const reloadModelFilter = () => {
  current = read();

  for (const listener of listeners) listener();
};
