/**
 * What ⌘P (04-3) and ⌘⇧F (04-4) show under the field: one view each, from what is typed and the
 * ask for exactly that, so an older answer or an older failure never shows under new text.
 */
import { askFor, type AskState } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { FileMatches } from "./searchModel.ts";

/** What one ⌘P search is for: the place and the typed text. */
export interface PathQuery {
  readonly hostKey: string;
  readonly root: string;
  readonly text: string;
}

export type PathAsk = AskState<PathQuery, ReadonlyArray<string>, string>;

export type FinderView = Data.TaggedEnum<{
  /** Nothing typed: recent files, if any. */
  Recent: Record<never, never>;
  /** Text typed and its answer hasn't come. */
  Searching: Record<never, never>;
  Hits: { readonly paths: ReadonlyArray<string> };
  Failed: { readonly message: string };
}>;

export const FinderView = Data.taggedEnum<FinderView>();

type Answer<A> =
  | { readonly kind: "none" }
  | { readonly kind: "value"; readonly value: A }
  | { readonly kind: "failed"; readonly message: string };

/** The ask's answer for `input`, or none when the ask is for anything else. */
const answerOf = <I, A>(ask: AskState<I, A, string>, input: I): Answer<A> => {
  const { feed } = askFor(ask, input);

  if (Option.isSome(feed.end) && Option.isSome(feed.end.value))
    return { kind: "failed", message: feed.end.value.value };

  return Option.isSome(feed.value) ? { kind: "value", value: feed.value.value } : { kind: "none" };
};

export const finderViewOf = (query: PathQuery, ask: PathAsk): FinderView => {
  if (query.text === "") return FinderView.Recent();
  const answer = answerOf(ask, query);

  if (answer.kind === "failed") return FinderView.Failed({ message: answer.message });

  return answer.kind === "none" ? FinderView.Searching() : FinderView.Hits({ paths: answer.value });
};

/** The line cmdk shows when no row does. */
export const finderLine = (view: FinderView): string =>
  FinderView.$match(view, {
    Recent: () => "No recent files",
    Searching: () => "Searching…",
    Hits: () => "No files match",
    Failed: ({ message }) => message,
  });

/** What one ⌘⇧F search is for: the place, the pattern and both toggles. */
export interface GrepQuery {
  readonly hostKey: string;
  readonly root: string;
  readonly pattern: string;
  readonly regex: boolean;
  readonly caseSensitive: boolean;
}

export interface GrepAnswer {
  readonly files: ReadonlyArray<FileMatches>;
  readonly limited: boolean;
}

export type GrepAsk = AskState<GrepQuery, GrepAnswer, string>;

export type SearchView = Data.TaggedEnum<{
  /** Nothing typed: the hint. */
  Hint: Record<never, never>;
  /** A pattern typed and its matches haven't come: the settle timer or the grep. */
  Searching: Record<never, never>;
  Matches: GrepAnswer;
  Failed: { readonly message: string };
}>;

export const SearchView = Data.taggedEnum<SearchView>();

export const searchViewOf = (query: GrepQuery, ask: GrepAsk): SearchView => {
  if (query.pattern.trim() === "") return SearchView.Hint();
  const answer = answerOf(ask, query);

  if (answer.kind === "failed") return SearchView.Failed({ message: answer.message });

  return answer.kind === "none" ? SearchView.Searching() : SearchView.Matches(answer.value);
};

export const searchLine = (view: SearchView, place: string): string =>
  SearchView.$match(view, {
    Hint: () => `Text in ${place}`,
    Searching: () => "Searching…",
    Matches: () => "No matches",
    Failed: ({ message }) => message,
  });
