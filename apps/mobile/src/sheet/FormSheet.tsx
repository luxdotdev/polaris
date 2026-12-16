/**
 * A native form sheet (ADR 0145): `open` presents the `sheet/[id]` route with these detents and
 * the system grabber, and a drag down, Close or Back calls `onClose`. Compose it from
 * `SheetHeader`, wells and `StatusFooter`; the header and footer stay pinned.
 */
import { router, useRootNavigationState } from "expo-router";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DEFAULT_DETENTS, type Detent, detentFractions } from "./detents.ts";
import { presentSheet, sheets, stackMounted } from "./registry.ts";

export interface FormSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Resting heights, lowest first once resolved. Default medium, large. */
  readonly detents?: readonly Detent[];
  /** The detent it opens at, as an index into the resolved heights. Default 0, the lowest. */
  readonly initialIndex?: number;
  /** False keeps a drag from dismissing it; Close still does. Default true. */
  readonly dismissible?: boolean;
  /** False leaves the screen behind lit and live at every detent (MX-AH). Default true. */
  readonly scrim?: boolean;
  readonly children: ReactNode;
}

let ids = 0;

export const FormSheet = ({
  open,
  onClose,
  detents = DEFAULT_DETENTS,
  initialIndex = 0,
  dismissible = true,
  scrim = true,
  children,
}: FormSheetProps) => {
  const [id] = useState(() => `s${(ids += 1)}`);

  // A sheet open at launch waits for the root layout's stack.
  const ready = stackMounted(useRootNavigationState());
  const window = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  const fractions = detentFractions(detents, { height: window.height, topInset: top });

  const presentation = {
    detents: fractions,
    initialIndex: Math.min(Math.max(0, initialIndex), fractions.length - 1),
    dismissible,
    scrim,
  };

  const entry = { presentation, onClose, children };
  const latest = useRef(entry);
  const presented = useRef(false);

  // Every render: the presented sheet draws the owner's latest content.
  useLayoutEffect(() => {
    latest.current = entry;
    sheets.update(id, entry);
  });

  useEffect(() => {
    if (!open) {
      presented.current = false;
      sheets.close(id);

      return;
    }

    if (!ready || presented.current) return;

    // Presented once per opening, after any sheet it replaces has gone; `update` carries changes.
    presented.current = true;
    presentSheet(sheets, id, sheets.open(id, latest.current), (href) => router.push(href));
  }, [open, id, ready]);

  useEffect(() => () => sheets.remove(id), [id]);

  return null;
};
