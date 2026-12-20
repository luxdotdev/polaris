import { Data } from "effect";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import type * as P from "@polaris/protocol";
import type { LanguageId } from "../model/language.ts";

export interface LanguageRow {
  readonly label: string;
  readonly detail: string;
  readonly uri?: string;
  readonly range?: typeof P.LanguageRange.Type;
  readonly encoding?: typeof P.LanguagePositionEncoding.Type;
  readonly run?: () => void;
}

/** Where the file's language tooling stands, one tag per case (04-12). */
export type LanguageTooling = Data.TaggedEnum<{
  /** Nothing runs for this file here; `fact` says why (no capability, no identity…). */
  NoTooling: { readonly fact: string };
  Checking: Record<never, never>;
  NeedsTrust: Record<never, never>;
  Failed: Record<never, never>;
  /** Configured, waiting for a provider to serve the document. */
  Synchronizing: Record<never, never>;
  Ready: {
    readonly providers: readonly string[];
    /** The LSP methods its servers serve now ("textDocument/rename"), for the right-click menu. */
    readonly methods: readonly string[];
  };
}>;

export const LanguageTooling = Data.taggedEnum<LanguageTooling>();

/** A query's answer: in flight, waiting for a provider, answered, or out of date after an edit. */
export type QueryPhase = "loading" | "waiting" | "answered" | "stale";

export type LanguagePanelState = Data.TaggedEnum<{
  Closed: Record<never, never>;
  /** Results a language command asked for (References, Problems…). */
  Query: {
    readonly title: string;
    readonly phase: QueryPhase;
    readonly rows: readonly LanguageRow[];
  };
  /** A message about one action (Completion, Edit acceptance); it closes on the next edit. */
  Notice: { readonly title: string; readonly rows: readonly LanguageRow[] };
}>;

export const LanguagePanelState = Data.taggedEnum<LanguagePanelState>();

export interface LanguageViewState {
  readonly language: LanguageId;
  readonly manual: LanguageId | null;
  readonly tooling: LanguageTooling;
  readonly panel: LanguagePanelState;
}

export const languageStore = createStore<{
  readonly files: Readonly<Record<string, LanguageViewState>>;
}>(() => ({ files: {} }));

const patch = (key: string, next: (file: LanguageViewState) => LanguageViewState) =>
  languageStore.setState((state) => {
    const current = state.files[key];

    return current === undefined ? state : { files: { ...state.files, [key]: next(current) } };
  });

const isQuery = LanguagePanelState.$is("Query");

const waiting = (panel: LanguagePanelState): LanguagePanelState =>
  isQuery(panel) ? LanguagePanelState.Query({ ...panel, phase: "waiting", rows: [] }) : panel;

export const setLanguage = (key: string, language: LanguageId, manual: LanguageId | null) =>
  patch(key, (file) => ({ ...file, language, manual }));

/** New tooling; a query waits for it to be ready again unless `keep` (the same providers). */
export const setTooling = (key: string, tooling: LanguageTooling, keep = false) =>
  patch(key, (file) => ({ ...file, tooling, panel: keep ? file.panel : waiting(file.panel) }));

export const languageNotice = (key: string, title: string, rows: readonly LanguageRow[]) =>
  patch(key, (file) => ({ ...file, panel: LanguagePanelState.Notice({ title, rows }) }));

export const queryLoading = (key: string, title: string) =>
  patch(key, (file) => ({
    ...file,
    panel: LanguagePanelState.Query({ title, phase: "loading", rows: [] }),
  }));

/** The rows an open panel lists now (an answer, or why a navigation couldn't land). */
export const panelRows = (key: string, rows: readonly LanguageRow[]) =>
  patch(key, (file) => ({
    ...file,
    panel: LanguagePanelState.$match(file.panel, {
      Closed: () => file.panel,
      Query: ({ title }) => LanguagePanelState.Query({ title, phase: "answered", rows }),
      Notice: ({ title }) => LanguagePanelState.Notice({ title, rows }),
    }),
  }));

export const closePanel = (key: string) =>
  patch(key, (file) => ({ ...file, panel: LanguagePanelState.Closed() }));

/** The document changed: a query's answer is out of date and a notice no longer applies. */
export const panelEdited = (key: string) =>
  patch(key, (file) => ({
    ...file,
    panel: LanguagePanelState.$match(file.panel, {
      Closed: () => file.panel,
      Query: ({ title }) => LanguagePanelState.Query({ title, phase: "stale", rows: [] }),
      Notice: () => LanguagePanelState.Closed(),
    }),
  }));

/** A query waiting for a provider, once the tooling serving it is ready. */
export const waitsOnReady = (file: LanguageViewState | undefined) =>
  file !== undefined &&
  isQuery(file.panel) &&
  file.panel.phase === "waiting" &&
  LanguageTooling.$is("Ready")(file.tooling);

/** The providers serving the file now; none unless its tooling is ready. */
export const providersOf = (file: LanguageViewState | undefined): readonly string[] =>
  file !== undefined && LanguageTooling.$is("Ready")(file.tooling) ? file.tooling.providers : [];

export const useLanguage = (key: string) => useStore(languageStore, (state) => state.files[key]);
