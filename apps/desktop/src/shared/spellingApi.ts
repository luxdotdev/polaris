export interface SpellingApi {
  /** Null when `word` is spelled right (or no dictionary is loaded); else its corrections, best first. */
  readonly suggestions: (word: string) => ReadonlyArray<string> | null;
}
