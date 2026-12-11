/**
 * The `@` picker's answers for the word being typed: asked of the search per query, an answer to
 * an older query dropped. Within one `@` word the last rows stay up while the next query is read,
 * so the list doesn't blink; a new `@` word starts with none (`menuView.ts` decides what shows).
 */
import { answered, type Answered, answerFor } from "@polaris/view-state";
import { Option } from "effect";
import { useEffect, useState } from "react";
import { type MentionRow, mentionRows, type MentionSearch } from "../model/mentions.ts";

export interface MentionResults {
  /** The query these rows answer; null before the word's first answer. */
  readonly query: string | null;
  readonly rows: ReadonlyArray<MentionRow>;
  readonly failed: string | null;
}

export const NO_RESULTS: MentionResults = { query: null, rows: [], failed: null };

interface Asked {
  readonly word: number;
  readonly search: MentionSearch;
}

/** An answer belongs to its word and to the search that gave it (another Host or Workspace's isn't). */
const sameAsked = (a: Asked, b: Asked) => a.word === b.word && a.search === b.search;

/**
 * The search's answers for `query` (`mentionQueryOf`), where search exists. `word` counts the words
 * typed: an answer belongs to its word, so a new `@` word starts with none.
 */
export const useMentionResults = (
  search: MentionSearch | null,
  query: string | null,
  word: number
): MentionResults => {
  const [answer, setAnswer] = useState<Answered<Asked, MentionResults> | null>(null);

  useEffect(() => {
    if (search === null || query === null) return undefined;
    let current = true;

    void search(query).then(({ paths, failed }) => {
      if (current)
        setAnswer(answered({ word, search }, { query, rows: mentionRows(query, paths), failed }));
    });

    return () => {
      current = false;
    };
  }, [search, query, word]);

  if (search === null || query === null) return NO_RESULTS;

  return Option.getOrElse(answerFor(answer, { word, search }, sameAsked), () => NO_RESULTS);
};
