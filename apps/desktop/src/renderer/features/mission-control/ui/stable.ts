import { useState } from "react";

/** What is shown keeps its place as late results arrive (DESIGN.md, Stable rows). */
export const useStable = <A>(next: A, merge: (shown: A, next: A) => A, query: string): A => {
  const [shown, setShown] = useState({ value: next, query, source: next });

  if (shown.source === next && shown.query === query) return shown.value;
  const value = shown.query === query ? merge(shown.value, next) : next;

  setShown({ value, query, source: next });

  return value;
};
