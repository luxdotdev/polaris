/** When a sheet body scrolls its focused field into view. Pure over its ports, so it is tested. */
import { revealOffset } from "./keyboard.ts";

export interface RevealPorts<Field extends object> {
  readonly focused: () => Field | null;
  /** The field's top and height inside the body's content; `missing` when it is not in the body. */
  readonly measure: (
    field: Field,
    found: (top: number, height: number) => void,
    missing: () => void
  ) => void;
  readonly scrollTo: (y: number) => void;
  /** Runs `run` once the focus change has landed; returns its cancel. */
  readonly defer: (run: () => void) => () => void;
}

export interface FocusReveal {
  readonly overlapChanged: (overlap: number) => void;
  readonly bodyLaidOut: (viewport: number) => void;
  readonly scrolled: (offset: number) => void;
  /** A touch or content change that may have moved the focus: reveal if another field has it. */
  readonly focusMayHaveMoved: () => void;
  readonly dispose: () => void;
}

export const createFocusReveal = <Field extends object>(
  ports: RevealPorts<Field>,
  initialOverlap = 0
): FocusReveal => {
  let offset = 0;
  let viewport = 0;
  let covered = initialOverlap > 0;
  let revealed: Field | null = null;
  let cancel: (() => void) | null = null;

  const reveal = () => {
    const field = ports.focused();

    if (field === null) return;
    revealed = field;
    ports.measure(
      field,
      (top, height) => {
        const to = revealOffset({ top, height }, { offset, viewport });

        if (to !== null) ports.scrollTo(to);
      },
      () => undefined
    );
  };

  return {
    overlapChanged: (overlap) => {
      covered = overlap > 0;

      if (covered) reveal();
    },
    bodyLaidOut: (height) => {
      viewport = height;

      if (covered) reveal();
    },
    scrolled: (y) => {
      offset = y;
    },
    focusMayHaveMoved: () => {
      cancel?.();
      cancel = ports.defer(() => {
        cancel = null;
        const field = ports.focused();

        // The keyboard already covers the body, so a new field is revealed now; the overlap
        // and layout triggers handle the first focus.
        if (covered && field !== null && field !== revealed) reveal();
      });
    },
    dispose: () => cancel?.(),
  };
};
