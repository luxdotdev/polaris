/**
 * The tab's own UI state, per Lead: what the Intent column has focused, the selected row,
 * folds, filter and query, the Output tab, and an open review form. It outlives the view.
 */
import type { MessageAuthority } from "@polaris/protocol";
import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { focusOnShown } from "./model/focusView.ts";
import type { EndConfirm, Filter, ReceiptResult, ShownPick, WorkerFacts } from "./model/index.ts";

/**
 * What the Lead's Intent column shows instead of the Lead: a worker, or a handover, on the
 * Constellation it was set on (absent: whichever shows, for callers that don't know it).
 */
export type Focus =
  | { readonly kind: "task"; readonly taskId: string; readonly constellationId?: string }
  | { readonly kind: "handover"; readonly revision: number; readonly constellationId?: string };

export type ReviewMode = "approve" | "accept" | "send-back";

/** A note to the Lead being written (MessageLead.tsx), from the tab or a worker's sidebar row. */
export interface MessageDraft {
  /** Each draft's own: a new draft never takes the text typed into the one before. */
  readonly id: number;
  readonly title: string;
  readonly authority: MessageAuthority;
  readonly text: string;
}

let drafts = 0;

export const newDraft = (title: string, authority: MessageAuthority, text = ""): MessageDraft => ({
  id: ++drafts,
  title,
  authority,
  text,
});

/** "Message the lead about B1", prefilled "About B1 (its title): ". */
export const draftAbout = (taskId: string, title: string, authority: MessageAuthority) =>
  newDraft(`Message the lead about ${taskId}`, authority, `About ${taskId} (${title}): `);

/**
 * Where a viewer's draft lives: under its own session, so a Lead's draft and its Navigator's
 * never share a slot (selection and focus stay under the Lead's key).
 */
export const draftKey = (hostKey: string, viewerSessionId: string) =>
  leadKey(hostKey, viewerSessionId);

/** The Lead's Output tabs: the Logbook only exists in a Constellation. */
export type LeadTab = "constellation" | "logbook" | "changes";

export interface LeadUi {
  readonly focus: Focus | null;
  readonly selected: string | null;
  readonly folds: ReadonlyMap<string, boolean>;
  readonly filter: Filter;
  readonly query: string;
  /** The Round each Loop's stepper shows, by its Task id; absent shows the current one. */
  readonly rounds: ReadonlyMap<string, number>;
  /** A Loop's End confirm, open at the stop it was asked on (02-7). */
  readonly endConfirm: EndConfirm | null;
  /** The Stats popover is open. */
  readonly stats: boolean;
  /** The row whose ⋯ menu is open (the a / s keys and previews open it too). */
  readonly menu: string | null;
  /** The Claim card's review form, open on one Attempt. */
  readonly review: { readonly attemptId: string; readonly mode: ReviewMode } | null;
  readonly draft: MessageDraft | null;
  /** The Constellation the user picked in the header's selector; null shows the default. */
  readonly shown: ShownPick | null;
  /** The Constellation the focus, filters, folds and menus belong to; null before the first. */
  readonly viewing: string | null;
}

const EMPTY: LeadUi = {
  focus: null,
  selected: null,
  folds: new Map(),
  filter: "all",
  query: "",
  rounds: new Map(),
  endConfirm: null,
  stats: false,
  menu: null,
  review: null,
  draft: null,
  shown: null,
  viewing: null,
};

const store = createStore<Readonly<Record<string, LeadUi>>>(() => ({}));

export const leadKey = (hostKey: string, leadSessionId: string) =>
  `${hostKey}\u0000${leadSessionId}`;

export const useLeadUi = (key: string): LeadUi => useStore(store, (s) => s[key] ?? EMPTY);

export const leadUi = (key: string): LeadUi => store.getState()[key] ?? EMPTY;

export const patchLeadUi = (key: string, patch: (ui: LeadUi) => Partial<LeadUi>) =>
  store.setState((s) => {
    const current = s[key] ?? EMPTY;

    return { ...s, [key]: { ...current, ...patch(current) } };
  });

/** What belongs to one Constellation's view, cleared when another shows. */
const VIEW_RESET = {
  focus: null,
  selected: null,
  folds: new Map<string, boolean>(),
  rounds: new Map<string, number>(),
  endConfirm: null,
  filter: "all",
  query: "",
  stats: false,
  menu: null,
  review: null,
} satisfies Partial<LeadUi>;

/** The user picks one of the Lead's Constellations, knowing these: picking again refreshes them. */
export const showConstellation = (key: string, id: string, known: Iterable<string>) =>
  patchLeadUi(key, () => ({ shown: { id, known: new Set(known) } }));

/**
 * The tab now shows `id`, picked or by default: the view state of the one before goes with it.
 * The first one seen keeps what is already there (a preview may have set it).
 */
export const viewConstellation = (key: string, id: string) =>
  patchLeadUi(key, (ui) => {
    if (ui.viewing === id) return {};

    // The first one seen keeps a focus set for it (or for whichever shows), not another's.
    const kept = focusOnShown(ui.focus, id) === ui.focus;

    return ui.viewing === null && kept ? { viewing: id } : { viewing: id, ...VIEW_RESET };
  });

/** Keeps the view state with the Constellation on screen; mounted wherever a Lead's view is. */
export const useViewConstellation = (key: string, id: string) =>
  useLayoutEffect(() => {
    viewConstellation(key, id);
  }, [key, id]);

/**
 * Facts the renderer can't derive yet (liveness from the Harness slice, lease waits, handed-up
 * Claims), set by previews and, later, by the feeds that carry them. Keyed by Host.
 */
export interface Signals {
  readonly workers: ReadonlyMap<string, Partial<WorkerFacts>>;
  readonly receipts: ReadonlyMap<string, ReceiptResult>;
  readonly leadContext: ReadonlyMap<string, number>;
}

export const NO_SIGNALS: Signals = {
  workers: new Map(),
  receipts: new Map(),
  leadContext: new Map(),
};

const signals = createStore<Signals>(() => NO_SIGNALS);

export const useSignals = (): Signals => useStore(signals, (s) => s);

export const setSignals = (patch: Partial<Signals>) => signals.setState(patch);
