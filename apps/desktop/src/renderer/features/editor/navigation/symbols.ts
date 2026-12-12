/**
 * What Go to symbol in workspace (⌘T) shows: one view from the typed name, whether the file has
 * language tooling, and the ask for that name (05-3).
 */
import { askFor, type AskState } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { LanguageRow } from "../lsp/state.ts";

export type SymbolAsk = AskState<string, readonly LanguageRow[], "failed">;

export type SymbolsView = Data.TaggedEnum<{
  /** Nothing typed yet. */
  Hint: Record<never, never>;
  /** The file has no language tooling to ask. */
  Unavailable: Record<never, never>;
  /** A name is typed and its answer hasn't come: the debounce or the lookup. */
  Searching: Record<never, never>;
  NoMatch: Record<never, never>;
  Results: { readonly rows: readonly LanguageRow[] };
  Failed: Record<never, never>;
}>;

export const SymbolsView = Data.taggedEnum<SymbolsView>();

export interface SymbolsInput {
  /** The typed name, trimmed. */
  readonly query: string;
  readonly wired: boolean;
  readonly ask: SymbolAsk;
}

/** Another name's answer never shows: `askFor` starts afresh for a new name. */
export const symbolsViewOf = ({ query, wired, ask }: SymbolsInput): SymbolsView => {
  if (query === "") return SymbolsView.Hint();

  if (!wired) return SymbolsView.Unavailable();
  const { feed } = askFor(ask, query);

  if (Option.isSome(feed.end) && Option.isSome(feed.end.value)) return SymbolsView.Failed();

  if (Option.isNone(feed.value)) return SymbolsView.Searching();
  const rows = feed.value.value;

  return rows.length === 0 ? SymbolsView.NoMatch() : SymbolsView.Results({ rows });
};

/** The line under the field for every view but Results. */
export const symbolsLine = (view: SymbolsView): string | null =>
  SymbolsView.$match(view, {
    Hint: () => "Type a symbol's name",
    Unavailable: () => "Symbol search isn't available for this file.",
    Searching: () => "Searching…",
    NoMatch: () => "No symbols match",
    Results: () => null,
    Failed: () => "Couldn't search symbols. Type again to retry.",
  });
