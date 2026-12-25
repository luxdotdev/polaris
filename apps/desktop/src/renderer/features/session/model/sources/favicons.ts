/**
 * The favicons this window has shown or is waiting for. Rows for one site share a request; a site
 * without an icon is asked for again when a row next shows, as main remembers what it answered.
 */
import type { Favicon } from "../../../../../shared/faviconContract.ts";

export interface FaviconStore {
  readonly get: (host: string) => Favicon | null;
  /** Asks main for the icon unless it is here or on its way. */
  readonly load: (host: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** `ask` answers null, or rejects, for a site without an icon. */
export const createFaviconStore = (
  ask: (host: string) => Promise<Favicon | null>
): FaviconStore => {
  const icons = new Map<string, Favicon>();
  const asking = new Set<string>();
  const listeners = new Set<() => void>();

  const request = async (host: string) => {
    try {
      const icon = await ask(host);

      if (icon === null) return;
      icons.set(host, icon);

      for (const listener of listeners) listener();
    } catch {
      // The row keeps its stand-in mark.
    } finally {
      asking.delete(host);
    }
  };

  return {
    get: (host) => icons.get(host) ?? null,
    load: (host) => {
      if (icons.has(host) || asking.has(host)) return;
      asking.add(host);
      void request(host);
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
};
