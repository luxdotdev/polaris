/** A constellation whose first Snapshot is late says so, rather than loading for ever (ENG-1799). */
import { useEffect, useState } from "react";
import { ConstellationShown, SLOW_LOAD_MS } from "./feed.ts";

/** Whether `subject` has been loading for `SLOW_LOAD_MS`; another subject's wait starts over. */
export const useSlowLoad = (
  subject: string,
  shown: ConstellationShown,
  ms: number = SLOW_LOAD_MS
): boolean => {
  const loading = ConstellationShown.$is("Loading")(shown);
  const [slowFor, setSlowFor] = useState<string | null>(null);

  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setSlowFor(subject), ms);

    return () => {
      clearTimeout(timer);
      setSlowFor(null);
    };
  }, [loading, subject, ms]);

  return loading && slowFor === subject;
};
