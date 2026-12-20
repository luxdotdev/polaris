/** The Critical confirmation's sheet (MX-T): no drag dismisses it, so it ends through its actions. */
import type { ReactNode } from "react";
import { FormSheet } from "../../sheet/FormSheet.tsx";

export interface CriticalSheetProps {
  readonly open: boolean;
  /** Cancel: the sheet's own button, or the system Back. */
  readonly onCancel: () => void;
  /** Its one detent, in points: the content's height and the sheet's chrome. */
  readonly height: number;
  readonly children: ReactNode;
}

export const CriticalSheet = ({ open, onCancel, height, children }: CriticalSheetProps) => (
  <FormSheet open={open} onClose={onCancel} detents={[height]} dismissible={false}>
    {children}
  </FormSheet>
);
