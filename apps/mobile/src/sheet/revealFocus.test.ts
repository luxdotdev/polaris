import { describe, expect, test } from "bun:test";
import { createFocusReveal } from "./revealFocus.ts";

interface Field {
  readonly top: number;
  readonly height: number;
}

const setup = (overlap = 0) => {
  let focused: Field | null = null;
  let deferred: (() => void) | null = null;
  const scrolls: number[] = [];

  const reveal = createFocusReveal<Field>(
    {
      focused: () => focused,
      measure: (field, found) => found(field.top, field.height),
      scrollTo: (y) => scrolls.push(y),
      defer: (run) => {
        deferred = run;

        return () => {
          deferred = null;
        };
      },
    },
    overlap
  );

  return {
    reveal,
    scrolls,
    focus: (field: Field | null) => {
      focused = field;
    },
    settle: () => deferred?.(),
  };
};

describe("revealing the focused field", () => {
  const first = { top: 100, height: 40 };
  const lower = { top: 400, height: 40 };

  test("a keyboard that rises reveals the field it covers", () => {
    const { reveal, scrolls, focus } = setup();

    reveal.bodyLaidOut(300);
    focus(lower);
    reveal.overlapChanged(280);

    expect(scrolls).toEqual([150]);
  });

  test("focus moving to a hidden field with the keyboard already up reveals it", () => {
    const { reveal, scrolls, focus, settle } = setup();

    reveal.bodyLaidOut(300);
    focus(first);
    reveal.overlapChanged(280);
    expect(scrolls).toEqual([]);

    focus(lower);
    reveal.focusMayHaveMoved();
    settle();

    expect(scrolls).toEqual([150]);
  });

  test("the same field is not revealed twice", () => {
    const { reveal, scrolls, focus, settle } = setup();

    reveal.bodyLaidOut(300);
    focus(lower);
    reveal.overlapChanged(280);
    reveal.focusMayHaveMoved();
    settle();

    expect(scrolls).toEqual([150]);
  });

  test("with no keyboard up a focus change scrolls nothing", () => {
    const { reveal, scrolls, focus, settle } = setup();

    reveal.bodyLaidOut(300);
    focus(lower);
    reveal.focusMayHaveMoved();
    settle();

    expect(scrolls).toEqual([]);
  });

  test("a keyboard already up when the sheet opens counts as covering", () => {
    const { reveal, scrolls, focus, settle } = setup(280);

    reveal.bodyLaidOut(300);
    focus(lower);
    reveal.focusMayHaveMoved();
    settle();

    expect(scrolls).toEqual([150]);
  });

  test("a field outside the body's focus (none focused) scrolls nothing", () => {
    const { reveal, scrolls, focus, settle } = setup(280);

    reveal.bodyLaidOut(300);
    focus(null);
    reveal.focusMayHaveMoved();
    settle();

    expect(scrolls).toEqual([]);
  });
});
