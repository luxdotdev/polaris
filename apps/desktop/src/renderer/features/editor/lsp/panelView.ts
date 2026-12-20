/** What the results panel shows, from the file's tooling and its panel together (04-12). */
import { Data } from "effect";
import { LanguagePanelState, LanguageTooling, type LanguageRow } from "./state.ts";

export type PanelView = Data.TaggedEnum<{
  Closed: Record<never, never>;
  Loading: { readonly title: string };
  Rows: { readonly title: string; readonly rows: readonly LanguageRow[] };
  Empty: { readonly title: string };
  /** The query's answer is out of date: the file changed after it was asked. */
  Stale: { readonly title: string };
  /** Waiting for a provider that won't come: the tooling's own reason instead of a spinner. */
  Unavailable: { readonly title: string; readonly why: string };
  Notice: { readonly title: string; readonly rows: readonly LanguageRow[] };
}>;

export const PanelView = Data.taggedEnum<PanelView>();

/** Why a waiting query can't be answered, or null while a provider may still come. */
const unavailable = (tooling: LanguageTooling): string | null =>
  LanguageTooling.$match(tooling, {
    NoTooling: ({ fact }) => fact,
    NeedsTrust: () =>
      "Language tooling needs trust. Open Settings → Languages and select this checkout.",
    Failed: () => "Language tooling is unavailable. Check Settings → Languages for this host.",
    Checking: () => null,
    Synchronizing: () => null,
    Ready: () => null,
  });

export const panelViewOf = (tooling: LanguageTooling, panel: LanguagePanelState): PanelView =>
  LanguagePanelState.$match(panel, {
    Closed: () => PanelView.Closed(),
    Notice: ({ title, rows }) => PanelView.Notice({ title, rows }),
    Query: ({ title, phase, rows }) => {
      if (phase === "stale") return PanelView.Stale({ title });

      if (phase === "answered")
        return rows.length === 0 ? PanelView.Empty({ title }) : PanelView.Rows({ title, rows });
      const why = phase === "waiting" ? unavailable(tooling) : null;

      return why === null ? PanelView.Loading({ title }) : PanelView.Unavailable({ title, why });
    },
  });
