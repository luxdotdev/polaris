/**
 * Compare on the conflict banner (05-10): pressed for one file, it shows that file's text against
 * the disk's, and only while that file is in conflict; another tab or a resolved conflict ends it.
 */
import { useState } from "react";

export const useCompare = (file: string | null, theirs: string | null) => {
  const [pressedFor, setPressedFor] = useState<{ file: string; theirs: string } | null>(null);

  const comparing =
    file !== null && theirs !== null && pressedFor?.file === file && pressedFor.theirs === theirs;

  return {
    comparing,
    toggle: () =>
      setPressedFor(comparing || file === null || theirs === null ? null : { file, theirs }),
  };
};
