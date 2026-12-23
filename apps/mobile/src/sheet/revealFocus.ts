/**
 * When a sheet body scrolls its focused field into view: on the field's own focus and on each
 * change of the keyboard or the body, once per frame, so a resize scrolls against its final
 * layout. Pure over its ports, so it is tested.
 */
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
  /** Runs `run` on the next frame, once this one's layout has landed; returns its cancel. */
  readonly nextFrame: (run: () => void) => () => void;
}

export interface FocusReveal {
  readonly overlapChanged: (overlap: number) => void;
  readonly bodyLaidOut: (viewport: number) => void;
  readonly scrolled: (offset: number) => void;
  /** A field in the body took the focus, by touch or not. */
  readonly fieldFocused: () => void;
  readonly dispose: () => void;
}

export const createFocusReveal = <Field extends object>(
  ports: RevealPorts<Field>,
  initialOverlap = 0
): FocusReveal => {
  let offset = 0;
  let viewport = 0;
  let covered = initialOverlap > 0;
  let cancel: (() => void) | null = null;

  const reveal = () => {
    const field = ports.focused();

    if (!covered || field === null) return;
    ports.measure(
      field,
      (top, height) => {
        const to = revealOffset({ top, height }, { offset, viewport });

        if (to !== null) ports.scrollTo(to);
      },
      () => undefined
    );
  };

  /** Each trigger replaces the one waiting: only the frame's last state is revealed against. */
  const request = () => {
    cancel?.();
    cancel = ports.nextFrame(() => {
      cancel = null;
      reveal();
    });
  };

  return {
    overlapChanged: (overlap) => {
      covered = overlap > 0;

      if (covered) request();
    },
    bodyLaidOut: (height) => {
      viewport = height;

      if (covered) request();
    },
    scrolled: (y) => {
      offset = y;
    },
    // With no keyboard yet, its rise reveals the field: `covered` is read on the frame.
    fieldFocused: request,
    dispose: () => {
      cancel?.();
      cancel = null;
    },
  };
};
