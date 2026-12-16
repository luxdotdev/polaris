import { useSyncExternalStore } from "react";
import { sheets } from "./registry.ts";

/** Whether a sheet is open, so a surface that collapses on blur can stay put under it. */
export const useSheetOpen = (): boolean => useSyncExternalStore(sheets.subscribe, sheets.anyOpen);
