/**
 * The open sheets (ADR 0145): each `FormSheet` keeps its props here under its id, and the
 * `sheet/[id]` route the router presents as a native form sheet draws them. Pure, so it is tested.
 */
import { Schema } from "effect";
import type { ReactNode } from "react";

/** How the router presents one sheet: its Expo Router `formSheet` options. */
export interface SheetPresentation {
  /** Fractions of the tallest a sheet may be, ascending. */
  readonly detents: ReadonlyArray<number>;
  readonly initialIndex: number;
  /** False keeps a drag from dismissing it. */
  readonly dismissible: boolean;
  /** False leaves the screen behind lit and live at every detent (MX-AH). */
  readonly scrim: boolean;
}

export interface SheetEntry {
  readonly presentation: SheetPresentation;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /** Counts each opening, so a screen left over from an earlier one never closes a newer one. */
  readonly generation: number;
  readonly open: boolean;
}

export interface SheetRegistry {
  readonly get: (id: string) => SheetEntry | undefined;
  /** Whether any sheet is open: presenting one takes the keyboard, so a field loses focus. */
  readonly anyOpen: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  /** Opens the sheet (a new generation) and says which, for its route. */
  readonly open: (id: string, entry: Omit<SheetEntry, "generation" | "open">) => number;
  /** Keeps an open sheet's content and handlers current. */
  readonly update: (id: string, entry: Omit<SheetEntry, "generation" | "open">) => void;
  readonly close: (id: string) => void;
  /**
   * The presented screen went away (a drag, Close, or Back): its owner hears `onClose` once, and
   * only when that screen is the sheet's current opening and it was still open.
   */
  readonly dismissed: (id: string, generation: number) => void;
  /** The owner unmounted. */
  readonly remove: (id: string) => void;
  /** A screen presenting the opening `generation` mounted; `dismissed` says it went. */
  readonly shown: (id: string, generation: number) => void;
  /** Whether a presented screen is on its way out: its sheet closed or opened again since. */
  readonly leaving: () => boolean;
}

export const sheetRegistry = (): SheetRegistry => {
  const entries = new Map<string, SheetEntry>();
  const listeners = new Set<() => void>();
  const screens = new Map<string, { readonly id: string; readonly generation: number }>();
  let generations = 0;

  const changed = () => listeners.forEach((listener) => listener());

  const close = (id: string) => {
    const entry = entries.get(id);

    if (entry === undefined || !entry.open) return;
    entries.set(id, { ...entry, open: false });
    changed();
  };

  return {
    get: (id) => entries.get(id),
    anyOpen: () => [...entries.values()].some((entry) => entry.open),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    open: (id, entry) => {
      generations += 1;
      entries.set(id, { ...entry, generation: generations, open: true });
      changed();

      return generations;
    },
    update: (id, entry) => {
      const current = entries.get(id);

      if (current === undefined || !current.open) return;
      entries.set(id, { ...current, ...entry });
      changed();
    },
    close,
    dismissed: (id, generation) => {
      const entry = entries.get(id);
      const wasShown = screens.delete(`${id}:${generation}`);

      if (entry === undefined || !entry.open || entry.generation !== generation) {
        if (wasShown) changed();

        return;
      }

      close(id);
      entry.onClose();
    },
    remove: (id) => {
      close(id);
      entries.delete(id);
    },
    shown: (id, generation) => {
      screens.set(`${id}:${generation}`, { id, generation });
    },
    leaving: () =>
      [...screens.values()].some(({ id, generation }) => {
        const entry = entries.get(id);

        return entry === undefined || !entry.open || entry.generation !== generation;
      }),
  };
};

/** The app's one registry. */
export const sheets = sheetRegistry();

/** The route that presents a sheet, and how it reads back the sheet's id and opening. */
export const SHEET_ROUTE = "sheet/[id]";

export const sheetHref = (id: string, generation: number): string =>
  `/sheet/${encodeURIComponent(id)}?generation=${generation}`;

/**
 * Presents an opened sheet once no other sheet's screen is leaving (F5b): a sheet that takes
 * another's place waits for that screen to go, so the native stack never holds both.
 */
export const presentSheet = (
  registry: SheetRegistry,
  id: string,
  generation: number,
  push: (href: string) => void,
  defer: (run: () => void) => void = queueMicrotask
): void => {
  let done = false;
  let unsubscribe = (): void => undefined;

  const attempt = () => {
    if (done) return;
    const entry = registry.get(id);
    const stale = entry === undefined || !entry.open || entry.generation !== generation;

    if (!stale && registry.leaving()) return;
    done = true;
    unsubscribe();

    if (!stale) push(sheetHref(id, generation));
  };

  // Deferred past the commit: a sibling closing in the same commit is seen as leaving.
  defer(() => {
    if (done) return;
    unsubscribe = registry.subscribe(attempt);
    attempt();
  });
};

/** A sheet route's params: the id of the `FormSheet` it presents. */
export const isSheetParams = Schema.is(Schema.Struct({ id: Schema.String }));

/** The router's root state, as far as `stackMounted` reads it. */
export interface RootState {
  readonly routes: ReadonlyArray<{ readonly state?: { readonly type?: string } | undefined }>;
}

/**
 * Whether the root layout's stack has mounted: until then the root state is the linking's
 * initial guess, without a `type`, and a push lands in a second root that remounts the app.
 */
export const stackMounted = (root: RootState | undefined): boolean =>
  root?.routes[0]?.state?.type === "stack";
