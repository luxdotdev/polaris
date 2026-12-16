/** Expo Router's `formSheet` options for one sheet's presentation. Pure, so it is tested. */
import type { SheetPresentation } from "./registry.ts";

/** The options on `background`; without a presentation yet, one full-height detent. */
export const formSheetOptions = (
  presentation: SheetPresentation | undefined,
  background: string
) => ({
  presentation: "formSheet" as const,
  headerShown: false,
  sheetGrabberVisible: true,
  sheetAllowedDetents: presentation === undefined ? [1] : [...presentation.detents],
  sheetInitialDetentIndex: presentation?.initialIndex ?? 0,
  sheetLargestUndimmedDetentIndex:
    presentation?.scrim === false ? ("last" as const) : ("none" as const),
  // A drag down dismisses the sheet only while this is on.
  gestureEnabled: presentation?.dismissible ?? true,
  contentStyle: { backgroundColor: background },
});
