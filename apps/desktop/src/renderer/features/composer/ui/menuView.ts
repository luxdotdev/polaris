/**
 * Explicit view state (ADR 0145) for what shows above the composer (01-11): the `/` menu, its
 * loading card or notice, or the `@` picker. The render and the editor's keys read this one view.
 */
import { Data } from "effect";
import type { TypedWord } from "../editor/state.ts";
import type { Menu } from "../model/commands.ts";
import type { MentionRow } from "../model/mentions.ts";
import type { CommandNotice } from "../model/notice.ts";
import type { MentionResults } from "./useMentionPicker.ts";

export type MenuView = Data.TaggedEnum<{
  None: Record<never, never>;
  Notice: { readonly notice: CommandNotice };
  CommandsLoading: Record<never, never>;
  Commands: { readonly menu: Menu; readonly active: number };
  MentionsSearching: Record<never, never>;
  /** `current` is false while these rows answer an earlier query of the same word. */
  Mentions: {
    readonly rows: ReadonlyArray<MentionRow>;
    readonly active: number;
    readonly current: boolean;
  };
  MentionsFailed: { readonly message: string };
}>;

export const MenuView = Data.taggedEnum<MenuView>();

/** The highlighted row, and the list it was moved in: the other list starts at its first row. */
export interface Highlight {
  readonly list: "commands" | "mentions";
  readonly at: number;
}

export const FIRST_ROW: Highlight = { list: "commands", at: 0 };

export interface MenuInput {
  readonly typed: Pick<TypedWord, "sigil" | "query"> | null;
  /** esc was pressed on this word. */
  readonly dismissed: boolean;
  /** The composer has a file search, so `@` opens the picker. */
  readonly mentionsOn: boolean;
  /** The `/` list matched for the word, if any. */
  readonly menu: Menu | null;
  readonly notice: CommandNotice | null;
  /** The Host's list is still being read. */
  readonly loading: boolean;
  /** Some commands are known already. */
  readonly listed: boolean;
  readonly results: MentionResults;
  readonly highlight: Highlight;
}

const activeIn = (highlight: Highlight, list: Highlight["list"], count: number) =>
  highlight.list === list ? Math.max(0, Math.min(highlight.at, count - 1)) : 0;

/** Rows of an earlier query stay up only while the same word is typed on or back (or ⇥ goes in). */
const sameWord = (query: string, answered: string) =>
  query.startsWith(answered) || answered.startsWith(query);

const mentionsOf = (query: string, results: MentionResults, highlight: Highlight): MenuView => {
  const current = results.query === query;

  if (results.query === null || !sameWord(query, results.query))
    return MenuView.MentionsSearching();

  if (results.failed !== null)
    return current
      ? MenuView.MentionsFailed({ message: results.failed })
      : MenuView.MentionsSearching();

  if (results.rows.length > 0)
    return MenuView.Mentions({
      rows: results.rows,
      active: activeIn(highlight, "mentions", results.rows.length),
      current,
    });

  // An `@` word that matches no file is just text: the picker closes, and ↵ sends.
  return current ? MenuView.None() : MenuView.MentionsSearching();
};

/** The `@` query the picker searches: an `@` word esc hasn't closed, where `@` opens the picker. */
export const mentionQueryOf = (
  input: Pick<MenuInput, "typed" | "dismissed" | "mentionsOn">
): string | null =>
  input.typed?.sigil === "@" && !input.dismissed && input.mentionsOn ? input.typed.query : null;

export const menuViewOf = (input: MenuInput): MenuView => {
  const { typed, highlight } = input;

  if (typed === null || input.dismissed) return MenuView.None();

  if (typed.sigil === "@") {
    const query = mentionQueryOf(input);

    return query === null ? MenuView.None() : mentionsOf(query, input.results, highlight);
  }

  if (input.notice !== null) return MenuView.Notice({ notice: input.notice });

  if (input.menu !== null)
    return MenuView.Commands({
      menu: input.menu,
      active: activeIn(highlight, "commands", input.menu.options.length),
    });

  return input.loading && !input.listed ? MenuView.CommandsLoading() : MenuView.None();
};

/** Whatever shows above the prompt takes ↑ ↓ ↵ ⇥ esc, so ↵ never sends under a visible card. */
export const ownsKeys = (view: MenuView) => !MenuView.$is("None")(view);
