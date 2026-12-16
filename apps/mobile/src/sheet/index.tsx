/**
 * Sheets (ADR 0145): native form sheets with detents and the system grabber, presented by the
 * router's `sheet/[id]` route, and the parts they are composed from (Paper MX-H).
 */
export { FormSheet, type FormSheetProps } from "./FormSheet.tsx";

export { type Detent } from "./detents.ts";

export { useSheetOpen } from "./useSheetOpen.ts";

export {
  HeroWell,
  SheetHeader,
  SheetKicker,
  StatusFooter,
  StatusItem,
  Well,
  type SheetHeaderProps,
  type StatusFooterProps,
} from "./parts.tsx";

export { SheetDemo } from "./demo.tsx";
