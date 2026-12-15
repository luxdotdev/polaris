/**
 * The app rests portrait except on a window with a hinge (src/duo/orientation.ts); the file diff
 * screen unlocks landscape while it is open, for MX-R's split, and rests again on leave (ENG-569).
 */
import { unlockAsync } from "expo-screen-orientation";
import { useEffect } from "react";
import { restOrientation } from "../duo/orientation.ts";

export const useLandscapeWhileOpen = (): void => {
  useEffect(() => {
    void unlockAsync();

    return restOrientation;
  }, []);
};
